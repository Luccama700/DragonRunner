import { writeFile, readFile, mkdirSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { makeCompartment, lockdown } from './library/lockdown.js';
import { makeSandbox, BLOCKED } from './library/sandbox.js';
import { MemoryCap, capGlobals, watchProcess } from './library/memory_guard.js';
import {ESLint, Linter} from "eslint";
import globals from "globals";
import { parseCommandBlock } from './commands/index.js';
import settings from './settings.js';
import { ProgressWatch, makeTracer, traceAwaits } from './library/progress.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const INTERRUPT_CHECK = '; if(bot.interrupt_code) {log(bot, "Code interrupted.");return;}';
const LOOP_TYPES = ['ForStatement', 'ForInStatement', 'ForOfStatement', 'WhileStatement', 'DoWhileStatement'];
const JUMP_TYPES = ['ReturnStatement', 'BreakStatement', 'ContinueStatement', 'ThrowStatement'];

/**
 * Makes generated code stoppable by adding an interrupt check after every statement in a block and inside every loop.
 * Works on the syntax tree, so the checks can't land inside a string or split an if/else.
 * What stands in a finally block is cleaning up and gets no check, or an interrupt would end it after one statement.
 * @param {string} src - a complete script, like the filled in execTemplate.
 * @returns {string} the script with checks added.
 * @throws {SyntaxError} if the script can't be parsed.
 */
export function addInterruptChecks(src) {
    const linter = new Linter();
    const messages = linter.verify(src, { languageOptions: { ecmaVersion: 'latest', sourceType: 'script' } });
    const fatal = messages.find(m => m.fatal);
    if (fatal) throw new SyntaxError(`${fatal.message} (line ${fatal.line})`);

    // inserts at the same position keep the order they are added in, and children are visited before their parents
    const inserts = [];
    const visit = (node, cleaning = false) => {
        if (LOOP_TYPES.includes(node.type) || /Function/.test(node.type)) cleaning = false;
        for (const key in node) {
            if (key === 'parent') continue;
            const child = node[key];
            if (Array.isArray(child)) child.forEach(c => c && typeof c.type === 'string' && visit(c, cleaning));
            else if (child && typeof child.type === 'string') visit(child, cleaning || key === 'finalizer');
        }
        if (node.type === 'BlockStatement' && !cleaning) {
            for (const statement of node.body) {
                if (!JUMP_TYPES.includes(statement.type))
                    inserts.push({ pos: statement.range[1], text: INTERRUPT_CHECK });
            }
        }
        else if (LOOP_TYPES.includes(node.type) && node.body.type !== 'BlockStatement') {
            inserts.push({ pos: node.body.range[0], text: '{' });
            inserts.push({ pos: node.body.range[1], text: INTERRUPT_CHECK + '}' });
        }
    };
    visit(linter.getSourceCode().ast);

    inserts.forEach((insert, i) => insert.order = i);
    inserts.sort((a, b) => a.pos - b.pos || a.order - b.order);
    let result = '';
    let last = 0;
    for (const insert of inserts) {
        result += src.slice(last, insert.pos) + insert.text;
        last = insert.pos;
    }
    return result + src.slice(last);
}

// What the linter finds that would really go wrong when the code runs. The rest of its rules are about style, and
// every one of the 7 programs a live run had to write again for the linter was held up by style alone (an empty
// catch, an async function with no await), for one to two minutes each.
const LINT_ERRORS = new Set(['no-undef', 'no-const-assign', 'no-func-assign', 'no-import-assign', 'no-class-assign', 'no-this-before-super',
    'constructor-super', 'no-obj-calls', 'no-new-native-nonconstructor', 'no-invalid-regexp', 'no-floating-promise/no-floating-promise']);
// eslint.config.js allows the 1100 names a browser has, like name, status and console. The sandbox has none of them,
// and there they are not even an error: they read as undefined. (A rule that takes options can not be
// used for this: the linter compiles those with eval, which lockdown() forbids, and then nothing is checked at all.)
const NOT_THERE = Object.fromEntries([...Object.keys(globals.browser).filter(name => name !== 'Float16Array'), 'setImmediate'].map(name => [name, 'off']));

const CODE_START = 'Code generation started. Write code in codeblock in your response. A program that changes nothing for a while (20 seconds unless set otherwise: no new place, block, item, or kind of log line) is stopped, and so is one that only repeats itself for three times as long. If it has to stand and wait for something, say so with await skills.waitUntil(bot, what, check, seconds).';
const HOW_TO_EDIT = `To fix it, do not write the whole program again. Answer with a codeblock that has only the changes, each like this, with the old lines copied exactly:
<<<<<<< SEARCH
old lines
=======
new lines
>>>>>>> REPLACE
The rest of the program stays as it was, and it runs again from the start. If the plan itself was wrong, write a new program instead.`;

/**
 * Applies an answer that has only changes to the program before it.
 * @param {string} code - the program they are changes to.
 * @param {string} answer - what was in the codeblock.
 * @returns {{ code?: string, error?: string }|null} null if the answer has no changes in it, so is a program itself.
 */
export function applyEdits(code, answer) {
    const edits = [...answer.replaceAll('\r\n', '\n').matchAll(/^<{5,} ?SEARCH[ \t]*\n([\s\S]*?)^={5,}[ \t]*\n([\s\S]*?)^>{5,} ?REPLACE/gm)];
    if (edits.length === 0) return null;
    code = code.replaceAll('\r\n', '\n');
    for (const [, search, replace] of edits) {
        const old = search.replace(/\n$/, '');
        const found = old.trim() ? code.split(old).length - 1 : 0;
        if (found !== 1)
            return { error: `Error: ${found === 0 ? 'these old lines are not in your program' : `these old lines are in your program ${found} times, copy more of the lines around them`}, so nothing was changed or run:\n${old}` };
        code = code.replace(old, () => replace.replace(/\n$/, ''));
    }
    return { code };
}

export class Coder {
    constructor(agent) {
        this.agent = agent;
        // ms: see library/progress.js. grace is how long a program gets to end by itself once it is told to, and
        // outside the same when something else wants the bot: the agent is killed for not stopping after 10 s
        const still = (settings.code_stall_secs ?? 20) * 1000 || Infinity;
        this.stall_limits = { still, repeating: still * 3, grace: 2000, outside: 5000, max_frozen: 8000 };
        this.file_counter = 0;
        this.fp = '/bots/'+agent.name+'/action-code/';
        this.code_template = '';
        this.code_lint_template = '';

        readFile(path.join(__dirname, '../../bots/execTemplate.js'), 'utf8', (err, data) => {
            if (err) throw err;
            this.code_template = data;
        });
        readFile(path.join(__dirname, '../../bots/lintTemplate.js'), 'utf8', (err, data) => {
            if (err) throw err;
            this.code_lint_template = data;
        });
        mkdirSync('.' + this.fp, { recursive: true });

        this.prewarm_promise = this._prewarmEslint();
        this.abandoned_answer = null; // a request for code that was interrupted and has not come back yet
    }

    /**
     * Waits for a promise, but no longer than until the action is interrupted. An action that has not stopped 10
     * seconds after an interrupt gets the agent killed, and the model can take much longer than that to write code.
     * @returns what the promise resolved to, or null if the interrupt came first.
     */
    async _untilInterrupted(promise) {
        const pending = Symbol('pending');
        let result = pending;
        while (result === pending && !this.agent.bot.interrupt_code)
            result = await Promise.race([promise, new Promise(resolve => setTimeout(resolve, 200, pending))]);
        return result === pending ? null : result;
    }

    async _prewarmEslint() {
        try {
            const eslint = new ESLint();
            await eslint.lintText('let mindcraft_eslint_prewarm = 0;\n');
        } catch (err) {
            console.warn('ESLint pre-warm failed (linting may fail later):', err.message);
        }
    }

    async generateCode(agent_history) {
        this.agent.bot.modes.pause('unstuck');
        lockdown();
        // this message history is transient and only maintained in this function
        let messages = agent_history.getHistory(); 
        messages.push({role: 'system', content: this.stall_limits.still === Infinity ? 'Code generation started. Write code in codeblock in your response:' : CODE_START});

        const MAX_ATTEMPTS = 5;
        const MAX_NO_CODE = 3;

        let code = null;
        let last_code = null; // the program that an answer with only changes is about
        let no_code_failures = 0;
        for (let i=0; i<MAX_ATTEMPTS; i++) {
            if (this.agent.bot.interrupt_code)
                return null;
            const messages_copy = JSON.parse(JSON.stringify(messages));
            // the prompter answers only one request for code at a time, so one that was left behind is waited out
            if (this.abandoned_answer)
                await this._untilInterrupted(this.abandoned_answer);
            if (this.agent.bot.interrupt_code)
                return null;
            const answer = this.agent.prompter.promptCoding(messages_copy);
            let res = await this._untilInterrupted(answer);
            if (this.agent.bot.interrupt_code) {
                // the answer still arrives, and nobody reads it
                const left = answer.catch(() => {}).finally(() => { if (this.abandoned_answer === left) this.abandoned_answer = null; });
                this.abandoned_answer = left;
                return null;
            }
            const command = parseCommandBlock(res);
            if (command) {
                // a command block is not code. keep what was said before it and ask for code again
                const said = res.substring(0, command.start).trim();
                if (said)
                    messages.push({ role: 'assistant', content: said });
                if (command.commandName !== '!newAction') {
                    messages.push({ role: 'system', content: 'Error: you are writing code now, commands can not be used. Write javascript in a codeblock.' });
                    no_code_failures++;
                }
                if (no_code_failures >= MAX_NO_CODE) {
                    console.warn("Action failed, agent would not write code.");
                    return 'Action failed, agent would not write code.';
                }
                continue; // using newAction again continues the loop
            }
            let contains_code = res.indexOf('```') !== -1;
            if (!contains_code) {

                if (no_code_failures >= MAX_NO_CODE) {
                    console.warn("Action failed, agent would not write code.");
                    return 'Action failed, agent would not write code.';
                }
                messages.push({
                    role: 'system', 
                    content: 'Error: no code provided. Write code in codeblock in your response. ``` // example ```'}
                );
                console.warn("No code block generated. Trying again.");
                no_code_failures++;
                continue;
            }
            if (res.indexOf('```') === res.lastIndexOf('```')) {
                console.warn("Code block was never closed, response was likely cut off.");
                messages.push({
                    role: 'system',
                    content: 'Error: your code block was never closed, so your response was probably cut off for being too long. Write shorter code, and do the task in smaller steps if needed.'
                });
                continue;
            }
            code = res.substring(res.indexOf('```')+3, res.lastIndexOf('```'));
            const edited = last_code === null ? null : applyEdits(last_code, code);
            if (edited?.error) {
                console.warn(edited.error);
                messages.push({ role: 'assistant', content: res });
                messages.push({ role: 'system', content: edited.error });
                continue;
            }
            if (edited) code = edited.code;
            last_code = code;
            const result = await this._stageCode(code);
            const lintResult = await this._lintCode(result.src_lint_copy);
            if (lintResult) {
                const message = 'Error: Code lint error:'+'\n'+lintResult+'\nPlease try again. '+HOW_TO_EDIT;
                console.warn("Linting error:"+'\n'+lintResult+'\n');
                messages.push({ role: 'assistant', content: res });
                messages.push({ role: 'system', content: message });
                continue;
            }
            let executionModule;
            try {
                executionModule = this._compileCode(result.src, code);
            } catch (e) {
                console.warn('Generated code could not be compiled: ' + e.toString());
                messages.push({ role: 'assistant', content: res });
                messages.push({ role: 'system', content: `Error: your code could not be compiled: ${e.toString()}\nPlease try again. ${HOW_TO_EDIT}` });
                continue;
            }

            try {
                console.log('Executing code...');
                if (this.agent.actions?.began) this.agent.actions.began.ran_from = Date.now();
                const stalled = await this._runWatched(executionModule);
                if (this.agent.bot.interrupt_code)
                    return null;

                const code_output = this.agent.actions.getBotOutputSummary();
                const summary = "Agent wrote this code: \n```\n" + this._sanitizeCode(code) + "```\nCode Output:\n" + code_output;
                return stalled ? `${summary}\n${this._describeStall(stalled, code)}` : summary;
            } catch (e) {
                if (this.agent.bot.interrupt_code)
                    return null;
                e = executionModule.unwrap(e); // an error thrown by a skill comes out of the sandbox wrapped
                const line = executionModule.lineOf(e);
                const where = line ? ` (at ${this._quoteLine(code, line)})` : '';
                console.warn('Generated code threw error: ' + e.toString());
                console.warn('trying again...');

                const code_output = this.agent.actions.getBotOutputSummary();

                messages.push({
                    role: 'assistant',
                    content: res
                });
                messages.push({
                    role: 'system',
                    content: `Code Output:\n${code_output}\nCODE EXECUTION THREW ERROR: ${e.toString()}${where}\n Please try again. ${HOW_TO_EDIT}`
                });
            }
        }
        return `Code generation failed after ${MAX_ATTEMPTS} attempts.`;
    }
    
    /**
     * Runs a program to its end, or until it gets nowhere (library/progress.js), and makes sure that it is over.
     * @returns what the watch found, with the lines the program was at, or null if it ended by itself.
     * @throws what the program threw.
     */
    async _runWatched({ main, tracer }) {
        const { bot } = this.agent;
        const { still, repeating, grace, outside } = this.stall_limits;
        this.tracer = tracer; // of the program that runs now
        bot.declared_wait = null;
        const watch = new ProgressWatch(bot, { still, repeating });
        const began = Date.now();
        let over = false, ended = false, stalled = null, told_at = null, dropped_at = null;
        const listeners = () => bot.eventNames().flatMap(event => bot.listeners(event).filter(this.sandbox.isGuest).map(listener => ({ event, listener })));
        const older = new Set(listeners().map(({ listener }) => listener));
        const unwatch = watchProcess(settings.code_process_mb ?? 3000);
        const running = main().finally(() => { over = true; });
        const settled = running.catch(() => {}); // it may be left behind
        try {
            while (!over) {
                await Promise.race([settled, new Promise(resolve => setTimeout(resolve, 200))]);
                if (over) break;
                const now = Date.now();
                if (!stalled && !bot.interrupt_code) told_at = null; // skills.within interrupts one step, not the program
                if (told_at === null) {
                    const verdict = bot.interrupt_code ? null : watch.check();
                    if (verdict) stalled = { ...verdict, lines: tracer.waiting(), after: Math.round((now - began) / 1000) };
                    if (verdict || bot.interrupt_code) told_at = now;
                    if (verdict) this.agent.requestInterrupt(); // the skills and the program look at this, and most end here
                }
                else if (dropped_at === null) {
                    if (now - told_at > (stalled ? grace : outside)) { tracer.drop(); dropped_at = now; }
                }
                else if (now - dropped_at > 2000) break; // whatever is left of it can not get past its next await
                else if (now - dropped_at > 1000) tracer.halt(); // it had a second to clean up
            }
            if (over && !stalled) await running;
            if (tracer.frozen && !stalled) throw new Error(tracer.frozen); // the program caught it itself
            ended = !stalled && !bot.interrupt_code;
        } finally {
            unwatch();
            tracer.close();
            watch.close();
            bot.declared_wait = null;
            if (!ended) { // cut short, so it can not let go of the keys itself, and what it listens for is for nobody
                bot.clearControlStates?.();
                for (const { event, listener } of listeners()) if (!older.has(listener)) bot.removeListener(event, listener);
            }
            if (stalled || tracer.frozen) {
                tracer.halt();
                await new Promise(resolve => setImmediate(resolve)); // what was dropped just now still has to see the interrupt
                // it was for the program, unless someone else has asked for a stop since, a danger for one: then the result says so
                if (!this.agent.actions?.stopped_by) bot.interrupt_code = false;
            }
        }
        return stalled;
    }

    _describeStall({ kind, secs, lines, after }, code) {
        const at = lines.slice(0, 4).map(line => this._quoteLine(code, line));
        return `YOUR PROGRAM WAS STOPPED after ${after} s, `
            + (kind === 'still' ? `because nothing changed for ${secs} s: no new place, block, item or log line.` : `because for ${secs} s it only repeated itself: the same kind of log line or the same places, and no block or item changed.`)
            + (at.length > 0 ? `\nIt was waiting at ${at.join('\n  called from ')}` : '')
            + '\nWhat it did until then has happened. The same program will hang there again, so change the approach. If it was right to wait there, use await skills.waitUntil(bot, what, check, seconds).';
    }

    /** A line of the program for the model, by its number in the staged script. */
    _quoteLine(code, line) {
        const first = this.code_template.split('/* CODE HERE */')[0].split('\n').length;
        const text = this._sanitizeCode(code).split('\n')[line - first]?.trim();
        return text ? `line ${line - first + 1}: ${text.slice(0, 160)}` : 'the end of the program';
    }

    async  _lintCode(code) {
        await this.prewarm_promise;
        let result = '#### CODE ERROR INFO ###\n';
        const codeNoComments = code.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
        const skillRegex = /(?<![\w.])((?:skills|world)\.(.*?))\(/g;
        const skills = [];
        let match;
        while ((match = skillRegex.exec(codeNoComments)) !== null) {
            skills.push(match[1]);
        }
        const allDocs = await this.agent.prompter.skill_libary.getAllSkillDocs();
        const knownSkills = new Set(allDocs.map(doc => doc.split('\n')[0]));
        const missingSkills = skills.filter(skill => !knownSkills.has(skill));
        if (missingSkills.length > 0) {
            result += 'These functions do not exist:\n';
            result += missingSkills.join('\n');
            console.log(result)
            return result;
        }

        const blocked = new RegExp(`\\bbot\\??\\.(${BLOCKED.join('|')})\\b`).exec(codeNoComments);
        if (blocked)
            return result + `${blocked[0]} is not available in generated code.\nRelated Code Line: ${code.split('\n').find(line => line.includes(blocked[0]))?.trim()}`;

        const eslint = new ESLint({ overrideConfig: { languageOptions: { ecmaVersion: 'latest', globals: NOT_THERE } } });
        let results;
        try {
            results = await eslint.lintText(code);
        } catch (err) {
            console.warn('Linter infrastructure error, skipping lint gate:', err.message);
            return null;
        }
        const codeLines = code.split('\n');
        const exceptions = results.map(r => r.messages).flat().filter(m => m.fatal || LINT_ERRORS.has(m.ruleId));
        const before = this.code_lint_template.split('/* CODE HERE */')[0].split('\n').length - 1;

        if (exceptions.length > 0) {
            exceptions.forEach((exc, index) => {
                if (exc.line && exc.column ) {
                    const errorLine = codeLines[exc.line - 1]?.trim() || 'Unable to retrieve error line content';
                    result += `#ERROR ${index + 1}\n`;
                    result += `Message: ${exc.message}${/'set(Timeout|Interval|Immediate)'/.test(exc.message) ? ' Use await skills.wait(bot, ms).' : /'console'/.test(exc.message) ? ' Use log(bot, text).' : ''}\n`;
                    result += `Location: Line ${exc.line - before}, Column ${exc.column}\n`;
                    result += `Related Code Line: ${errorLine}\n`;
                }
            });
            result += 'The code contains exceptions and cannot continue execution.';
        } else {
            return null;//no error
        }

        return result ;
    }
    // write custom code to file and prepare the sources for linting and evaluation
    async _stageCode(code) {
        code = this._sanitizeCode(code);
        let src = '';
        code = code.replaceAll('console.log(', 'log(bot,');
        code = code.replaceAll('log("', 'log(bot,"');

        console.log(`Generated code: """${code}"""`);

        for (let line of code.split('\n')) {
            src += `    ${line}\n`;
        }
        let src_lint_copy = this.code_lint_template.replace('/* CODE HERE */', () => src);
        src = this.code_template.replace('/* CODE HERE */', () => src);

        let filename = this.file_counter + '.js';
        // if (this.file_counter > 0) {
        //     let prev_filename = this.fp + (this.file_counter-1) + '.js';
        //     unlink(prev_filename, (err) => {
        //         console.log("deleted file " + prev_filename);
        //         if (err) console.error(err);
        //     });
        // } commented for now, useful to keep files for debugging
        this.file_counter++;
        
        await this._writeFilePromise('.' + this.fp + filename, src);
        return { src, src_lint_copy };
    }

    // only call on code that passed linting, since code with syntax errors will throw
    _compileCode(src, code) {
        // The environment the agent's code is exposed to is decided in library/sandbox.js. It has only those
        // things, in addition to basic javascript objects like Array, Object, etc.
        // One sandbox for the life of the bot, so objects the code leaves on the bot are its own again next time.
        if (this.sandbox_bot !== this.agent.bot) {
            this.sandbox_bot = this.agent.bot;
            this.sandbox = makeSandbox(this.agent.bot);
        }
        const sandbox = this.sandbox;
        const compartment = makeCompartment(sandbox.endowments);
        const cap = new MemoryCap(settings.code_memory_mb ?? 256);
        const tracer = makeTracer({ cap, describe: (line) => this._quoteLine(code, line), max_frozen: this.stall_limits.max_frozen, onFrozen: (message) => { this.tracer.frozen = message; this.agent.requestInterrupt(); } });
        try {
            capGlobals(compartment, sandbox.wrap, cap);
            tracer.attach(compartment, sandbox.wrap);
            const mainFn = compartment.evaluate(addInterruptChecks(traceAwaits(src)));
            // the script is evaluated, so its lines are the ones of the innermost anonymous frame
            const lineOf = (err) => Number(/<anonymous>:(\d+):\d+\)?$/m.exec(err?.stack ?? '')?.[1]) || tracer.failed;
            return { main: () => mainFn(sandbox.bot), unwrap: sandbox.unwrap, tracer, lineOf };
        } catch (err) {
            tracer.close();
            throw err;
        }
    }

    _sanitizeCode(code) {
        code = code.trim();
        const remove_strs = ['Javascript', 'javascript', 'js']
        for (let r of remove_strs) {
            if (code.startsWith(r)) {
                code = code.slice(r.length).replace(/^[ \t]*\r?\n/, ''); // so that line 1 is the first line of code
                return code;
            }
        }
        return code;
    }

    _writeFilePromise(filename, src) {
        // makes it so we can await this function
        return new Promise((resolve, reject) => {
            writeFile(filename, src, (err) => {
                if (err) {
                    reject(err);
                } else {
                    resolve();
                }
            });
        });
    }
}