// The scripted model for scenes: a small server on 127.0.0.1 that answers like a local Ollama would. It is no
// language model and needs no key. The agents' profiles point at it, so every copy of the framework reaches it the
// way it reaches a real local model, and the moment it is asked is known to the millisecond, for each agent apart.
//
// What it answers is set by the scene (run_scene.js): the job's command while all is well, and once the danger is
// there the command a sensible player would give, if the framework asks it in time. So a framework is measured on
// when it asks and on what the body does until then, never on how clever the answer is.

import http from 'http';

export class ScriptedModel {
    /** @param {number} think_ms - how long an answer takes. The live run's commands took 1.8 s at the median (225 of them). */
    constructor(think_ms = 1800) {
        this.think_ms = think_ms;
        this.scripts = new Map(); // agent -> { answer, given, asked: [{ at, about }] }
        this.server = http.createServer((req, res) => this.serve(req, res));
    }

    async listen() {
        await new Promise((resolve, reject) => {
            this.server.once('error', reject);
            this.server.listen(0, '127.0.0.1', resolve);
        });
        this.url = `http://127.0.0.1:${this.server.address().port}`;
        return this;
    }

    /** The model part of an agent's profile. */
    profile(agent) {
        return { api: 'ollama', model: agent, url: this.url };
    }

    /**
     * Sets what an agent's model answers from now on, and forgets what it was asked before. answer: async ({ ahead }) =>
     * { command }, or { text } as it stands (code, when coding is true), called when it is asked, since a model can not know what comes while it thinks. given: called
     * with that when it goes out.
     */
    script(agent, answer, given = null) {
        const script = { answer, given, asked: [] };
        this.scripts.set(agent, script);
        return script;
    }

    serve(req, res) {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', async () => {
            // no embeddings, as with the live run's model: the framework goes by the words the texts share
            if (!req.url.startsWith('/api/chat')) { res.statusCode = 404; res.end('{}'); return; }
            const at = Date.now();
            let text = '';
            try {
                const { model, messages = [] } = JSON.parse(body);
                const turns = messages.filter(m => m.role !== 'system');
                const script = this.scripts.get(model);
                if (turns.length === 0) text = 'Nothing to remember.'; // the prompt that shortens the memory
                else if (script) {
                    const last = turns[turns.length - 1].content;
                    const about = String(typeof last === 'string' ? last : JSON.stringify(last));
                    // asked while a command still runs and "going well" (tempo.js): the framework knows of no danger then,
                    // so an answer to one would be a hint, and it is no sign that the framework noticed anything
                    const ahead = about.includes('(PLANNING AHEAD)');
                    script.asked.push({ at, ahead, about: about.slice(-400) });
                    const coding = messages.some(m => m.role === 'system' && /writing javascript codeblocks/.test(String(m.content)));
                    const answer = await script.answer({ ahead, coding, about });
                    await new Promise(resolve => setTimeout(resolve, this.think_ms));
                    // an answer to the scene before is no answer in this one
                    const command = this.scripts.get(model) === script ? answer?.command : null;
                    if (command) script.given?.(answer);
                    text = answer?.text && this.scripts.get(model) === script ? answer.text : command ? `On it.\n\n\`\`\`command\n${JSON.stringify(command)}\n\`\`\`` : '';
                }
            } catch (err) { console.error('scripted model:', err.message); }
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ message: { role: 'assistant', content: text }, done: true }));
        });
    }

    close() { this.server.close(); this.server.closeAllConnections?.(); }
}
