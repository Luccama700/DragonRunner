import { writeFileSync } from 'fs';
import { History } from './history.js';
import { MemoryBank } from './memory_bank.js';
import { Coder } from './coder.js';
import { VisionInterpreter } from './vision/vision_interpreter.js';
import { Prompter } from '../models/prompter.js';
import { initModes } from './modes.js';
import { initBot } from '../utils/mcdata.js';
import { watchAggro, isHostile } from './library/mobs.js';
import { watchPortals } from './portals.js';
import { installReflexes } from './reflexes.js';
import { installSenses } from './library/senses.js';
import { watchFurnaces } from './library/smelting.js';
import { watchBelongings } from './library/belongings.js';
import { wearIfBetter } from './library/by_hand.js';
import { containsLegacyCommand, parseLegacyCommand, parseCommandBlock, formatCommand, commandExists, executeCommand, isAction, blacklistCommands } from './commands/index.js';
import { runSteps, lookAround, HeadStart } from './tempo.js';
import { ActionManager } from './action_manager.js';
import { SelfPrompter } from './self_prompter.js';
import { WakeUp } from './wake.js';
import { guardLine } from './death_box.js';
import { handleTranslation, handleEnglishTranslation } from '../utils/translator.js';
import { serverProxy, sendOutputToServer } from './mindserver_proxy.js';
import settings from './settings.js';
import { speak } from './speak.js';
import { log, validateNameFormat, handleDisconnection } from './connection_handler.js';

const MOVED_OFF = 3; // blocks from where the model was asked that make it another place
const ABOUT_HERE = ['!digDown', '!placeHere', '!digStairs']; // commands that say no place

/** Puts what the modes said since the last time into the agent's history, with `where` before it. Returns whether there was any. */
async function tellBehaviors(agent, where = '') {
    let log = agent.bot.modes.flushBehaviorLog().trim();
    if (!log) return false;
    const MAX_LOG = 500;
    if (log.length > MAX_LOG) log = '...' + log.substring(log.length - MAX_LOG);
    await agent.history.add('system', 'Recent behaviors log: \n' + where + log);
    return true;
}

export class Agent {
    /**
     * @param {boolean} load_mem - take up the memory and history saved on disk.
     * @param {string} init_message - a system message the agent is prompted with once it is in the game.
     * @param {string} note - something the agent should know without being prompted for it: it is put in the
     *     recent behaviors log, and reaches the agent with its next prompt, whenever that comes.
     */
    async start(load_mem=false, init_message=null, note=null) {
        // messages from other bots (!messageBot) that wait for this agent's next prompt, and the ones that wake it
        this.bot_messages = [];
        this.bot_interrupts = [];
        this.bot_interrupt_timer = null;
        this.prompting = 0;
        // limits on interrupts, by the bot that sent them: {at, after}. prompts are numbered as they start, and a
        // turn has been taken since an interrupt once a prompt that started after it was handed over has finished
        this.bot_interrupted_by = {};
        this.prompts_started = 0;
        this.prompts_finished = 0;
        // what players said within settings.listen_cooldown of each other, waiting to be answered together
        this.player_messages = [];
        this.player_message_timer = null;
        // timers the agent set for itself with !setTimer: {seconds, message, at, handle}. Saved with the memory
        this.timers = [];
        this._disconnectHandled = false;

        // Initialize components
        this.actions = new ActionManager(this);
        this.prompter = new Prompter(this, settings.profile);
        this.name = (this.prompter.getName() || '').trim();
        console.log(`Initializing agent ${this.name}...`);
        
        // Validate Name Format
        // connection_handler now ensures the message has [LoginGuard] prefix
        const nameCheck = validateNameFormat(this.name);
        if (!nameCheck.success) {
            log(this.name, nameCheck.msg);
            process.exit(1);
            return;
        }
        
        this.history = new History(this);
        this.bank = new MemoryBank(this);
        this.coder = new Coder(this);
        this.self_prompter = new SelfPrompter(this);
        await this.prompter.initExamples();

        let save_data = null;
        if (load_mem) {
            save_data = this.history.load();
            this.bank.load();
        }
        else this.history.setAside();
        this.blocked_actions = settings.blocked_actions;
        blacklistCommands(this.blocked_actions);

        console.log(this.name, 'logging into minecraft...');
        this.bot = initBot(this.name);
        // (r4) "leaves_first": false in the profile: leaves that are carried go into no wall, floor, bridge or pillar. "diamond_digs": false: stone
        // pickaxes are made and worn first also with a diamond one in the pack. Both hold in every command, so they are set here
        this.bot.leaves_first = this.prompter?.profile?.leaves_first !== false;
        this.bot.diamond_digs = this.prompter?.profile?.diamond_digs !== false;
        // "pick_stone": how much cobblestone, cobbled deepslate or blackstone is kept for new pickaxes and goes into no wall of digTunnel (64).
        // 0 is as it was: digTunnel keeps its fifteen, and getReadyForNether asks for none
        this.bot.pick_stone = Number(this.prompter?.profile?.pick_stone ?? 64) || undefined;
        installSenses(this.bot);
        watchAggro(this.bot);
        watchPortals(this.bot, `./bots/${this.name}/portals.json`, load_mem);
        installReflexes(this.bot);
        watchFurnaces(this.bot, { file: `./bots/${this.name}/furnaces.json`, load: load_mem, tell: (message) => this.tellOfFurnaces(message) });
        watchBelongings(this.bot, `./bots/${this.name}/belongings.json`);
        
        // Connection Handler
        const onDisconnect = (event, reason) => {
            if (this._disconnectHandled) return;
            this._disconnectHandled = true;

            // Log and Analyze
            // handleDisconnection handles logging to console and server
            const { type } = handleDisconnection(this.name, reason);
     
            process.exit(1);
        };
        
        // Bind events
        this.bot.once('kicked', (reason) => onDisconnect('Kicked', reason));
        this.bot.once('end', (reason) => onDisconnect('Disconnected', reason));
        this.bot.on('error', (err) => {
            if (String(err).includes('Duplicate') || String(err).includes('ECONNREFUSED')) {
                 onDisconnect('Error', err);
            } else {
                 log(this.name, `[LoginGuard] Connection Error: ${String(err)}`);
            }
        });

        initModes(this);

        this.bot.on('login', () => {
            console.log(this.name, 'logged in!');
            serverProxy.login();
            
            // Set skin for profile, requires Fabric Tailor. (https://modrinth.com/mod/fabrictailor)
            if (this.prompter.profile.skin)
                this.bot.chat(`/skin set URL ${this.prompter.profile.skin.model} ${this.prompter.profile.skin.path}`);
            else
                this.bot.chat(`/skin clear`);
        });
		const spawnTimeoutDuration = settings.spawn_timeout;
        const spawnTimeout = setTimeout(() => {
            const msg = `Bot has not spawned after ${spawnTimeoutDuration} seconds. Exiting.`;
            log(this.name, msg);
            process.exit(1);
        }, spawnTimeoutDuration * 1000);
        this.bot.once('spawn', async () => {
            try {
                clearTimeout(spawnTimeout);
                console.log('Initializing vision intepreter...');
                this.vision_interpreter = new VisionInterpreter(this, settings.allow_vision);

                // wait for a bit so stats are not undefined
                await new Promise((resolve) => setTimeout(resolve, 1000));
                
                console.log(`${this.name} spawned.`);
                this.clearBotLogs();
              
                // told once it has respawned, with where it is now and what it lost
                this.bank.onDeath = (report) => this.self_prompter.isActive() ? this.history.add('system', report) : this.handleMessage('system', report);
                this.bank.watch(this.bot);
                this._setupEventHandlers(save_data, init_message, note);
                this.startEvents();
              
                await new Promise((resolve) => setTimeout(resolve, 10000));

            } catch (error) {
                console.error('Error in spawn event:', error);
                process.exit(0);
            }
        });
    }

    async _setupEventHandlers(save_data, init_message, note=null) {
        const ignore_messages = [
            "Set own game mode to",
            "Set the time to",
            "Set the difficulty to",
            "Teleported ",
            "Set the weather to",
            "Gamerule "
        ];
        
        const respondFunc = async (username, message) => {
            if (message === "") return;
            if (username === this.name) return;
            // bots talk to each other with !messageBot only: what another bot says in chat is not for this one
            if (serverProxy.isOtherAgent(username)) return;
            if (settings.only_chat_with.length > 0 && !settings.only_chat_with.includes(username)) return;
            try {
                if (ignore_messages.some((m) => message.startsWith(m))) return;

                this.shut_up = false;

                console.log(this.name, 'received message from', username, ':', message);

                let translation = await handleEnglishTranslation(message);
                this.gatherMessage(username, translation);
            } catch (error) {
                console.error('Error handling message:', error);
            }
        }

		this.respondFunc = respondFunc;

        this.bot.on('whisper', respondFunc);
        
        this.bot.on('chat', (username, message, translate) => {
            // the output of another player's command, like "[steve: Set the time to 1000]", looks like chat from them
            if (translate === 'chat.type.admin') return;
            // open chat is answered only by a bot that is the one agent in the game: with more, every one of them
            // would answer, so they are whispered to. An agent that is not in the game does not count
            if (serverProxy.getNumOtherAgents() > 0) return;
            respondFunc(username, message);
        });

        // Set up auto-eat
        this.bot.autoEat.options = {
            priority: 'foodPoints',
            startAt: 14,
            bannedFood: ["rotten_flesh", "spider_eye", "poisonous_potato", "pufferfish", "chicken"]
        };

        // (z1) not in a fight. A meal takes the sword out of the hand and stands the bot still for 1.6 s, and the
        // auto-eat started one at 14 food with a zombie in its face. It waits until nothing hostile is in reach
        // and no fight is on; a bot that is starving eats all the same
        const eat = this.bot.autoEat.eat;
        this.bot.autoEat.eat = async (...args) => {
            const bot = this.bot;
            if (bot.food > 6 && bot.entity) {
                if (bot.in_combat || this.actions.currentActionLabel === 'action:attack') return false;
                for (const id in bot.entities) {
                    const entity = bot.entities[id];
                    if (entity !== bot.entity && isHostile(entity) && entity.position.distanceTo(bot.entity.position) < 6) return false;
                }
            }
            return eat(...args);
        };

        const fixed_goal = this.prompter.profile.goal;
        if (fixed_goal) {
            await this.history.add('system', (save_data ? 'Your process was restarted; the world went on. ' : 'You have just joined a new world. ') + (init_message ?? ''));
            await this.self_prompter.handleLoad(fixed_goal, 1);
            init_message = null;
        }
        else if (save_data?.self_prompt) {
            if (init_message) {
                this.history.add('system', init_message);
            }
            await this.self_prompter.handleLoad(save_data.self_prompt, save_data.self_prompting_state);
        }
        if (save_data?.timers?.length) this.restoreTimers(save_data.timers);
        if (note) this.bot.modes.behavior_log += note + '\n';
        if (init_message) {
            await this.handleMessage('system', init_message, 2);
        }
        // with no message it says nothing, and waits to be spoken to
    }

    requestInterrupt() {
        this.bot.interrupt_code = true;
        this.bot.stopDigging();
        this.bot.collectBlock.cancelTask();
        this.bot.pathfinder.stop();
        this.bot.pvp.stop();
    }

    clearBotLogs() {
        this.bot.output = '';
        this.bot.interrupt_code = false;
    }

    shutUp() {
        this.shut_up = true;
        // a timer would wake it again
        for (const timer of this.timers) clearTimeout(timer.handle);
        this.timers = [];
        this.history.save();
        if (this.self_prompter.isActive()) {
            this.self_prompter.stop(false);
        }
    }

    async handleMessage(source, message, max_responses=null) {
        if (!source || !message) {
            console.warn('Received empty message from', source);
            return false;
        }

        let used_command = false;
        if (max_responses === null) {
            max_responses = settings.max_commands === -1 ? Infinity : settings.max_commands;
        }
        if (max_responses === -1) {
            max_responses = Infinity;
        }

        const self_prompt = source === 'system' || source === this.name;
        const from_other_bot = serverProxy.isOtherAgent(source);

        if (!self_prompt && !from_other_bot) { // from a player, who can type commands the old way, like !stop
            const user_command_name = containsLegacyCommand(message);
            if (user_command_name) {
                if (!commandExists(user_command_name)) {
                    this.routeResponse(source, `Command '${user_command_name}' does not exist.`);
                    return false;
                }
                await this.runUserCommand(source, parseLegacyCommand(message), message);
                return true;
            }
        }

        // Now translate the message
        message = await handleEnglishTranslation(message);
        console.log('received message from', source, ':', message);

        const checkInterrupt = () => this.self_prompter.shouldInterrupt(self_prompt) || this.shut_up;
        
        await tellBehaviors(this);

        // Handle other user messages
        await this.history.add(source, message);
        this.history.save();

        if (!self_prompt && this.self_prompter.isActive()) // message is from user during self-prompting
            max_responses = 1; // force only respond to this message, then let self-prompting take over
        let planned = ''; // an answer the model gave while its last command still ran
        let deaths; // how many there were when the model was asked
        for (let i=0; i<max_responses; i++) {
            if (checkInterrupt()) break;
            this.flushBotMessages();
            await this.bank?.settled(); // after a death, not before the bot stands at its respawn point
            if (this.bank?.data.deaths.length !== deaths) planned = ''; // thought up for the body that died
            if (i > 0) await tellBehaviors(this); // what the reflexes did since: a goal loop goes round here for hours
            const danger = this.wake?.tell();
            if (danger) {
                await this.history.add('system', danger);
                planned = ''; // written without knowing of it
            }
            if (!planned) deaths = this.bank?.data.deaths.length;
            const asked_at = planned ? null : this.bot.entity?.position?.clone?.(); // a plan is for where its command ends
            const asked_when = Date.now();
            let history = this.history.getHistory();
            let res;
            this.prompting++;
            const prompt_number = ++this.prompts_started;
            // where the bot is moved while the model writes, an answer about that place is not for this one: see below
            const movedBy = () => { const here = this.bot.entity?.position; return asked_at && here && this.reflex_at >= asked_when ? asked_at.distanceTo(here) : 0; };
            const head = self_prompt && !planned && settings.start_early && this.self_prompter.isActive() ? new HeadStart(this, source, () =>
                this.bank?.data.deaths.length === deaths && !checkInterrupt() && this.prompts_started === prompt_number && movedBy() <= MOVED_OFF) : null;
            try {
                if (!planned) this.looked = lookAround(this.bot); // what the answer knows of
                res = planned || await (head ? this.prompter.promptConvo(history, text => head.hear(text)) : this.prompter.promptConvo(history));
                planned = '';
                this.prompts_finished = Math.max(this.prompts_finished, prompt_number);
            } finally {
                this.prompting--;
                if (this.wake && !head?.started) this.wake.answering = false;
            }

            console.log(`${this.name} full response to ${source}: ""${res}""`);

            if (head?.started && !head.fits(parseCommandBlock(res))) {
                // the answer broke off, or went on in a way that can not be run, after its first command had been started
                const command = parseCommandBlock(res);
                if (res.trim()) await this.history.add(this.name, command ? res.substring(0, command.end) : res);
                this.bot.coming_steps = []; // nothing comes after it
                const { result } = await head.run.catch(err => ({ result: String(err) }));
                await this.history.add('system', `${command?.error?.replace(' None was run.', '') ?? (command ? 'Your answer had another list in the end than the one it began with, and that one was not run.' : 'Your answer did not come whole.')} Only its first command was run, while you wrote the rest: ${formatCommand(head.step)}. ${result ?? 'Cut short.'}`);
                used_command = true;
                this.history.save();
                if (!res.trim() && this.prompts_started !== prompt_number) break; // a newer prompt has taken the turn
                continue;
            }

            if (res.trim().length === 0) {
                console.warn('no response')
                break; // empty response ends loop
            }

            const command = parseCommandBlock(res);

            if (command) { // ends with a command block
                res = res.substring(0, command.end); // everything after the command is ignored
                await this.history.add(this.name, res);
                const pre_message = res.substring(0, command.start).trim();

                if (command.error) {
                    // a hallucinated command, bad JSON or wrong params: the model gets the error and tries again
                    console.warn('Agent wrote a bad command:', command.error);
                    if (pre_message.length > 0)
                        this.routeResponse(source, pre_message);
                    await this.history.add('system', command.error);
                    continue;
                }

                const steps = [command, ...(command.next ?? [])], names = steps.map(step => step.commandName.substring(1)).join(', ');
                if (head?.started) { /* what follows was looked at when it was started */ }
                else if (this.bank?.data.deaths.length !== deaths) {
                    // an order from before the death, for a body that stood somewhere else and had its items
                    await this.history.add('system', `${names} did NOT run: you died while you were thinking.`);
                    continue;
                }
                if (!head?.started && checkInterrupt()) {
                    // the command is in the history already, and looked as if it had run
                    await this.history.add('system', `${names} did NOT run: a reflex or a player came first.`);
                    break;
                }
                // a reflex that took the bot somewhere else while the model thought: it is told, and a command that is about
                // the very place the bot stands at waits for a word from the model on the new one
                const moved = head?.started ? 0 : movedBy(), here = this.bot.entity?.position;
                await tellBehaviors(this, moved > MOVED_OFF ? `While you were thinking you were moved from ${asked_at.floored()} to ${here.floored()}.\n` : '');
                if (moved > MOVED_OFF && ABOUT_HERE.includes(steps[0].commandName)) {
                    await this.history.add('system', `${names} did NOT run: it is about the place where you stand, and that is another one now.`);
                    continue;
                }
                this.self_prompter.handleUserPromptedCmd(self_prompt, steps.some(step => isAction(step.commandName)));

                const ran = await runSteps(this, source, pre_message, command, checkInterrupt, i + 1 < max_responses, head?.started ? head : null);
                used_command = true;
                planned = ran.planned;
                if (!ran.result)
                    break;
            }
            else { // conversation response
                this.routeResponse(source, res);
                await this.history.add(this.name, res);
                break;
            }
            
            this.history.save();
        }
        this.history.save();

        return used_command;
    }

    /**
     * Runs a command a player gave directly, typed in chat or picked in the MindServer page, without asking the model.
     * @param {string} source - who gave it.
     * @param {Object} command - from parseLegacyCommand or buildCommand.
     * @param {string} message - what they wrote, if they typed it. Defaults to a newAction's prompt.
     * @returns {Promise<string | undefined>} what the command reported.
     */
    async runUserCommand(source, command, message = null) {
        if (command.error) {
            this.routeResponse(source, command.error);
            return command.error;
        }
        this.routeResponse(source, `*${source} used ${command.commandName.substring(1)}*`);
        // the model does not see a command someone else runs on it. It is told with its next prompt, in the recent
        // behaviors log, or it would not know why it is standing still or has stopped talking
        this.bot.modes.behavior_log += `${source} ran the command ${formatCommand(command)} on you.\n`;
        if (command.commandName === '!newAction') {
            // the model only sees this one of the commands a player gives, since it writes the code from it
            await this.history.add(source, message ?? command.params.prompt);
        }
        const result = await executeCommand(this, command);
        if (result)
            this.routeResponse(source, result);
        return result;
    }

    /**
     * Says what the bot answered in the game chat.
     * @param {string} to_player - who it answers. Not used: every answer goes to open chat.
     * @param {string} message - what the bot said.
     * @param {Object} command - the command it used, if any, shown after the message as settings.show_command_syntax says.
     */
    async routeResponse(to_player, message, command=null) {
        if (this.shut_up) return;
        let command_text = '';
        if (command && settings.show_command_syntax === 'full')
            command_text = `*${formatCommand(command)}*`;
        else if (command && settings.show_command_syntax === 'shortened')
            command_text = `*used ${command.commandName.substring(1)}*`;

        if (message || command_text)
            this.openChat(message, command_text);
    }

    /**
     * Says something in the game chat.
     * @param {string} message - translated to the chat language.
     * @param {string} untranslated - added after the message as it is, like the command used.
     */
    async openChat(message, untranslated='') {
        let to_translate = message;
        message = [(await handleTranslation(to_translate)).trim(), untranslated].filter(s => s).join(' ');
        // newlines are interpreted as separate chats, which triggers spam filters. replace them with spaces
        message = message.replaceAll('\n', ' ');

        if (settings.only_chat_with.length > 0) {
            for (let username of settings.only_chat_with) {
                this.bot.whisper(username, message);
            }
            sendOutputToServer(this.name, message);
        }
        else {
            if (settings.speak) {
                speak(to_translate, this.prompter.profile.speak_model);
            }
            if (settings.chat_ingame) {
                const limit = settings.max_ingame_chat_chars;
                const shown = message.length > limit && limit > 0 ? message.substring(0, limit - 3) + '...' : message;
                // the server kicks a player who is not an operator at ten lines in a row, one less for each second.
                // A list of quick commands is that many, so what would be too much is not shown in the game
                const lines = Math.ceil(shown.length / 256), now = Date.now();
                const load = Math.max(0, (this.chat_load ?? 0) - (now - (this.chat_at ?? now)) / 1000);
                this.chat_at = now;
                this.chat_load = load + lines <= 7 ? load + lines : load;
                if (load + lines <= 7) this.bot.chat(shown);
            }
                sendOutputToServer(this.name, message);
        }
    }

    startEvents() {
        // Custom events
        this.bot.on('time', () => {
            if (this.bot.time.timeOfDay == 0)
            this.bot.emit('sunrise');
            else if (this.bot.time.timeOfDay == 6000)
            this.bot.emit('noon');
            else if (this.bot.time.timeOfDay == 12000)
            this.bot.emit('sunset');
            else if (this.bot.time.timeOfDay == 18000)
            this.bot.emit('midnight');
        });

        let prev_health = this.bot.health;
        this.bot.lastDamageTime = 0;
        this.bot.lastDamageTaken = 0;
        this.bot.on('health', () => {
            if (this.bot.health < prev_health) {
                this.bot.lastDamageTime = Date.now();
                this.bot.lastDamageTaken = prev_health - this.bot.health;
            }
            prev_health = this.bot.health;
        });
        // Logging callbacks
        this.bot.on('error' , (err) => {
            console.error('Error event!', err);
        });
        // Use connection handler for runtime disconnects
        this.bot.on('end', (reason) => {
            if (!this._disconnectHandled) {
                const { msg } = handleDisconnection(this.name, reason);
                this.cleanKill(msg);
            }
        });
        this.bot.on('playerCollect', (collector, collected) => {
            if (collector !== this.bot.entity) return;
            const name = collected.getDroppedItem?.()?.name;
            if (/_(helmet|chestplate|leggings|boots)$/.test(name ?? '')) setTimeout(() => wearIfBetter(this.bot, name), 100); // the inventory hears of it a moment later
        });
        this.bot.on('death', () => {
            this.actions.cancelResume();
            this.actions.stop('death');
        });
        this.wake = new WakeUp(this);
        // what the bot was doing in the seconds before it died, written to the log with its name: where it
        // was, what was running, what its controls were set to and what its modes last said. The log's other
        // lines carry no name, so a death could not be laid at any mode's door
        const box = [];
        const boxed = setInterval(() => {
            const bot = this.bot;
            if (!bot?.entity) return;
            const p = bot.entity.position, v = bot.entity.velocity;
            const keys = ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'].filter(key => bot.controlState?.[key]).map(key => key[0] === 's' ? key.substring(0, 2) : key[0]).join('');
            const feet = bot.blockAt(p)?.name ?? '?', under = bot.blockAt(p.offset(0, -1, 0))?.name ?? '?';
            box.push(`${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)} v${v.x.toFixed(1)},${v.y.toFixed(1)},${v.z.toFixed(1)} ${bot.entity.onGround ? 'G' : 'a'} hp${Math.round(bot.health)} [${this.actions.currentActionLabel || 'idle'}] keys:${keys || '-'} ${bot.pathfinder?.isMoving?.() ? 'pf' : ''}${bot.targetDigBlock ? ' dig:' + bot.targetDigBlock.name : ''} on:${under} in:${feet}${guardLine(bot)} next:${bot.pathfinder?.nextStep?.() ?? ''}${bot._last_say ? ' say:' + bot._last_say : ''}`);
            bot._last_say = null;
            if (box.length > 40) box.shift();
        }, 250);
        this.bot.once('end', () => clearInterval(boxed));
        this.bot.on('death', () => {
            console.log(`DEATHBOX ${this.name}\n  ` + box.join('\n  '));
            box.length = 0;
        });
        this.bot.on('kicked', (reason) => {
            if (!this._disconnectHandled) {
                const { msg } = handleDisconnection(this.name, reason);
                this.cleanKill(msg);
            }
        });
        this.bot.on('messagestr', async (message, _, jsonMsg) => {
            if (jsonMsg.translate && jsonMsg.translate.startsWith('death') && message.startsWith(this.name)) {
                console.log('Agent died: ', message);
                this.bank?.deathMessage(message);
            }
        });
        this.bot.on('idle', () => {
            this.bot.clearControlStates();
            this.bot.pathfinder.stop(); // clear any lingering pathfinder
            this.bot.modes.unPauseAll();
            setTimeout(() => {
                if (this.isIdle()) {
                    this.actions.resumeAction();
                }
            }, 1000);
        });

        // This update loop ensures that each update() is called one at a time, even if it takes longer than the interval
        const INTERVAL = 300;
        let last = Date.now();
        setTimeout(async () => {
            while (true) {
                let start = Date.now();
                // one error in a mode or the self prompter ended this loop for good, and with it every mode
                try {
                    await this.update(start - last);
                } catch (err) {
                    console.error('Error in the agent update loop:', err);
                }
                let remaining = INTERVAL - (Date.now() - start);
                if (remaining > 0) {
                    await new Promise((resolve) => setTimeout(resolve, remaining));
                }
                last = start;
            }
        }, INTERVAL);

        const beat = () => { try { writeFileSync(`./bots/${this.name}/heartbeat`, String(Date.now())); } catch { /* next time */ } };
        beat();
        setInterval(beat, 5000);

        this.bot.emit('idle');
    }

    async update(delta) {
        await this.bot.modes.update();
        this.wake?.update(); // after the modes: a reflex comes before the model's turn
        this.self_prompter.update(delta);
    }

    /**
     * Takes what a player said. The model is asked settings.listen_cooldown milliseconds after the first message,
     * with everything said in that time before it as one prompt, so that several messages in a row cost one
     * answer and not one each. A command a player typed (like !stop) is not held back, and with a cooldown of 0
     * nothing is.
     */
    gatherMessage(source, message) {
        const cooldown = settings.listen_cooldown ?? 1000;
        if (!(cooldown > 0) || containsLegacyCommand(message)) return this.handleMessage(source, message);
        this.player_messages.push({ source, message });
        this.player_message_timer ??= setTimeout(async () => {
            this.player_message_timer = null;
            const messages = this.player_messages.splice(0);
            const last = messages.pop();
            if (!last) return;
            try {
                // the earlier ones go into the history as they were said, and the last one is what gets answered
                for (const m of messages) await this.history.add(m.source, m.message);
                await this.handleMessage(last.source, last.message);
            } catch (error) {
                console.error('Error handling message:', error);
            }
        }, cooldown);
    }

    /**
     * What this agent is doing, as other bots are told: 'acting' with the action's name, 'thinking' while the model
     * is writing its next turn, or 'idle', when nothing will prompt it again until something wakes it.
     * @returns {{status: string, action?: string}}
     */
    getStatus() {
        if (!this.isIdle()) return { status: 'acting', action: (this.actions.currentActionLabel || 'an action').replace(/^(action|mode):/, '') };
        if (this.prompting > 0) return { status: 'thinking' };
        if (this.self_prompter.isActive()) return { status: 'acting', action: 'its goal' };
        return { status: 'idle' };
    }

    /**
     * Takes a message another bot sent with !messageBot. Without interrupt it waits for this agent's next prompt and
     * wakes nothing. With interrupt the agent is prompted with it, after a short wait in which more of them are
     * gathered into the one prompt. Whatever the agent is doing goes on until it decides otherwise.
     *
     * One bot can not keep waking another: its interrupt is refused, and the message waits like any other, until
     * this agent has taken a turn since that bot's last interrupt, and until the cooldown since it has passed
     * (settings.bot_interrupt_cooldown_secs, 30 by default). The cooldown is what slows two bots that answer each
     * other's interrupts with interrupts.
     * An agent that was told to be quiet (stfu) takes no interrupt at all, until a player speaks to it again.
     * @returns {{status: string, action?: string, refused?: string, wait?: number}} what the agent was doing, for
     *   the sender, and for an interrupt that was refused why: 'quiet', 'turn' or 'cooldown', with the seconds
     *   left of the cooldown.
     */
    receiveBotMessage(from, message, interrupt) {
        const state = this.getStatus();
        if (interrupt && this.shut_up) {
            state.refused = 'quiet';
        } else if (interrupt) {
            const last = this.bot_interrupted_by[from];
            const cooldown = (settings.bot_interrupt_cooldown_secs ?? 30) * 1000;
            if (last && !(last.after !== null && this.prompts_finished > last.after)) {
                state.refused = 'turn';
            } else if (last && Date.now() - last.at < cooldown) {
                state.refused = 'cooldown';
                state.wait = Math.ceil((cooldown - (Date.now() - last.at)) / 1000);
            }
        }
        if (!interrupt || state.refused) {
            this.bot_messages.push({ from, message });
            return state;
        }
        this.bot_interrupted_by[from] = { at: Date.now(), after: null };
        this.bot_interrupts.push({ from, message });
        this.bot_interrupt_timer ??= setTimeout(() => {
            this.bot_interrupt_timer = null;
            const interrupts = this.bot_interrupts.splice(0);
            // from here on a prompt that starts has these in it
            for (const m of interrupts) if (this.bot_interrupted_by[m.from]) this.bot_interrupted_by[m.from].after = this.prompts_started;
            if (interrupts.length === 0) return;
            if (this.shut_up) {
                // told to be quiet while these were being gathered: they wait like any other message
                this.bot_messages.push(...interrupts);
                return;
            }
            // what was waiting for the next prompt came first, so it is given first, in the same message
            const waiting = this.waitingBotMessages();
            const lines = interrupts.map(m => `Interrupting message from bot ${m.from}: "${m.message}"`);
            if (waiting) lines.unshift(waiting);
            lines.push('Your reply text is not sent to a bot. To answer one, use the messageBot command.');
            this.handleMessage('system', lines.join('\n'));
        }, 2000);
        return state;
    }

    /**
     * Starts a timer that prompts the agent with its message when it runs out. At most three run at once.
     * @returns {{error?: string, running: {message: string, left: number}[]}} the timers that are running, with the
     *   seconds each has left, and why this one was not started if it was not.
     */
    setTimer(seconds, message) {
        const running = () => this.timers.map(t => ({ message: t.message, left: Math.max(0, Math.ceil((t.at + t.seconds * 1000 - Date.now()) / 1000)) }));
        if (this.timers.length >= 3) return { error: 'Three timers are running already, which is the most there can be.', running: running() };
        this.startTimer({ seconds, message, at: Date.now() });
        this.history.save();
        return { running: running() };
    }

    /**
     * Runs a timer from the time it was set at, which may be before a restart. One whose time ran out while the
     * agent was down goes off a few seconds after it is back, and says how late it is.
     * @param {{seconds: number, message: string, at: number}} timer
     */
    startTimer(timer) {
        const left = timer.at + timer.seconds * 1000 - Date.now();
        timer.handle = setTimeout(() => {
            this.timers = this.timers.filter(t => t !== timer);
            if (this.shut_up) {
                this.history.save();
                return;
            }
            const late = left < 0 ? ` (it ran out ${Math.round(-left / 1000)} seconds ago, while you were restarting)` : '';
            const text = `Timer completed after ${timer.seconds} seconds${late} with message: "${timer.message}"`;
            if (!this.self_prompter.isActive()) return this.handleMessage('system', text);
            // with a goal on, the goal loop takes the turn: a second loop beside it would cut its commands, and be cut by it
            this.history.add('system', text);
            if (this.actions.currentActionLabel.startsWith('action:')) this.actions.stop('timer');
        }, left < 0 ? 5000 : left);
        this.timers.push(timer);
    }

    /** Starts the timers that were running when the agent's memory was last saved. */
    restoreTimers(saved) {
        for (const { seconds, message, at } of saved.slice(0, 3)) {
            if (Number.isFinite(seconds) && Number.isFinite(at) && typeof message === 'string')
                this.startTimer({ seconds, message, at });
        }
        console.log(`Restored ${this.timers.length} timer(s) from memory.`);
    }

    /**
     * Tells the model that a furnace is done, gone or out of range. With a goal on it reads that with its next turn,
     * like its deaths: a prompt of its own would throw away the answer being written.
     * @returns {boolean} false if it is busy with no goal on. The furnace watch then tries again a second later.
     */
    tellOfFurnaces(message) {
        if (this.self_prompter.isActive()) {
            this.history.add('system', message);
            return true;
        }
        if (this.shut_up) return true; // the stats show it
        if (!this.isIdle() || this.prompting > 0) return false;
        this.handleMessage('system', message);
        return true;
    }

    /** Takes the messages that waited for the next prompt, as one line of text. Empty if there are none. */
    waitingBotMessages() {
        if (this.bot_messages.length === 0) return '';
        // a long backlog is cut to its newest ten
        const all = this.bot_messages.splice(0);
        const messages = all.slice(-10);
        const earlier = all.length - messages.length;
        return 'Messages from other bots since your last turn' + (earlier ? ` (the newest ${messages.length}, ${earlier} earlier not shown)` : '') + ': '
            + messages.map(m => `${m.from}: "${m.message}"`).join(', ');
    }

    /** Puts the messages that waited for the next prompt into the history, as one system message. */
    flushBotMessages() {
        const waiting = this.waitingBotMessages();
        if (waiting) this.history.add('system', waiting);
    }

    isIdle() {
        // an action that is waiting for another to stop is about to run: the gap between the two is not idleness
        return !this.actions.executing && !this.actions.waiting;
    }
    

    cleanKill(msg='Killing agent process...', code=1) {
        this.history.add('system', msg);
        this.bot.chat(code > 1 ? 'Restarting.': 'Exiting.');
        this.history.save();
        process.exit(code);
    }
}
