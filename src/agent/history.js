import { writeFileSync, readFileSync, readdirSync, statSync, mkdirSync, existsSync, renameSync } from 'fs';
import settings from './settings.js';
import { writeSafely } from '../utils/safe_file.js';
import { duration } from './memory_bank.js';

// what the providers give back as the answer when the call failed. As a summary it would replace everything known
const NO_ANSWER = /^\W*(my brain disconnected|no response data|vision is only supported)/i;
// a summary that failed is asked for again after this long
const RETRY_MS = 20000;
// how much of one message the summary is made from: programs of 30,000 characters made requests of 689,000
const SUMMARY_TURN_CHARS = 8000;
// how long add waits for a summary. The body stood still for about 27 s at each when it waited for all of it
const SUMMARY_WAIT_MS = 100;
// and how long when the summaries have fallen far behind, so that the conversation does not grow without end
const BEHIND_WAIT_MS = 5000;
// a summary that has not come after this long counts as failed: a request can hang for as long as the connection does
const SUMMARY_LIMIT_MS = 180000;
const NOTE_CHARS = 1500, ALL_NOTES_CHARS = 20000; // every note is in every prompt

const size = (turn) => typeof turn.content === 'string' ? turn.content.length : JSON.stringify(turn.content ?? '').length;

/** A message as the summary gets it: a very long one keeps its beginning and its end. */
function shortened(content) {
    if (typeof content !== 'string' || content.length <= SUMMARY_TURN_CHARS) return content;
    const head = Math.round(SUMMARY_TURN_CHARS * 0.7), tail = SUMMARY_TURN_CHARS - head;
    return `${content.slice(0, head)}\n...(${content.length - head - tail} characters left out)...\n${content.slice(-tail)}`;
}

export class History {
    constructor(agent) {
        this.agent = agent;
        this.name = agent.name;
        this.memory_fp = `./bots/${this.name}/memory.json`;
        this.full_history_fp = undefined;

        mkdirSync(`./bots/${this.name}/histories`, { recursive: true });

        this.turns = [];

        // Natural language memory as a summary of recent messages + previous memory
        this.memory = '';

        // Maximum number of messages to keep in context before saving chunk to memory
        this.max_messages = settings.max_messages;

        // and the most characters: a few long programs fill the context long before there are that many messages
        this.max_history_chars = settings.max_history_chars ?? 300000;

        // how many messages have left the context, and how many of those no summary was made of
        this.forgotten = 0;
        this.unsummarized = 0;
        this.cleared = 0;
        this.retry_at = 0;
        this.behind_wait_ms = BEHIND_WAIT_MS;
        this.summary_limit_ms = SUMMARY_LIMIT_MS;

        // Length the model is asked to keep its memory summary under
        this.max_memory_chars = settings.max_memory_chars ?? 4000;

        // Number of messages to remove from current history and save into memory
        const percent_to_compact = 0.75;
        this.summary_chunk_size = Math.floor(this.max_messages * percent_to_compact); 
        // chunking reduces expensive calls to promptMemSaving and appendFullHistory
        // and improves the quality of the memory summary
    }

    // a turn is kept with the time it was added, for the records. The model gets its role and content only
    getHistory() { // expects an Examples object
        return this.turns.map(({ role, content }) => JSON.parse(JSON.stringify({ role, content })));
    }

    /** Rewrites the memory from the old one and these turns. Returns false when no summary came, and the old memory is kept. */
    async summarizeMemories(turns) {
        console.log("Storing memories...");
        const cleared = this.cleared;
        let timer;
        const limit = new Promise(resolve => { timer = setTimeout(resolve, this.summary_limit_ms, ''); });
        // one that comes after the limit is not read: the turns it was made of are asked for again
        const new_memory = await Promise.race([this.agent.prompter.promptMemSaving(turns), limit]).finally(() => clearTimeout(timer));
        if (!new_memory || new_memory.trim().length === 0 || NO_ANSWER.test(new_memory)) {
            console.warn('Memory summary came back empty or as an error, keeping the old memory.');
            return false;
        }
        if (cleared !== this.cleared) return false; // the chat was cleared meanwhile: this is a memory of what is gone
        this.memory = new_memory;

        // the model is asked for max_memory_chars. models tend to overshoot a little, and cutting right at the
        // limit they were given would lose the end of nearly every summary, which is the newest information
        const cutoff = Math.round(this.max_memory_chars * 1.5);
        if (this.memory.length > cutoff) {
            this.memory = this.memory.slice(0, cutoff);
            this.memory += `...(Memory truncated to ${cutoff} chars. Compress it more next time)`;
        }

        console.log("Memory updated to: ", this.memory);
        return true;
    }

    async appendFullHistory(to_store) {
        if (this.full_history_fp === undefined) {
            const string_timestamp = new Date().toLocaleString().replace(/[/:]/g, '-').replace(/ /g, '').replace(/,/g, '_');
            this.full_history_fp = `./bots/${this.name}/histories/${string_timestamp}.json`;
            writeFileSync(this.full_history_fp, '[]', 'utf8');
        }
        try {
            const data = readFileSync(this.full_history_fp, 'utf8');
            let full_history = JSON.parse(data);
            full_history.push(...to_store);
            writeSafely(this.full_history_fp, JSON.stringify(full_history, null, 4));
        } catch (err) {
            console.error(`Error reading ${this.name}'s full history file: ${err.message}`);
        }
    }

    async add(name, content) {
        let role = 'assistant';
        if (name === 'system') {
            role = 'system';
        }
        else if (name !== this.name) {
            role = 'user';
            content = `${name}: ${content}`;
        }
        this.turns.push({role, content, time: Date.now()});

        // one compaction at a time: not every caller waits for add, and two at once summarized from the same old
        // memory, so the later one to finish threw the other's away
        this.compacting = (this.compacting ?? Promise.resolve()).then(() => this.compact()).catch(err => console.error('Error compacting history:', err));
        // the turns stay in the context until their summary is there, so nothing has to wait for it. Only when it has
        // fallen far behind does the next turn wait, and then for a few seconds, not for as long as it takes
        let timer;
        const wait_ms = this.turns.length < this.max_messages * 2 ? SUMMARY_WAIT_MS : this.behind_wait_ms;
        await Promise.race([this.compacting, new Promise(resolve => { timer = setTimeout(resolve, wait_ms); })]);
        clearTimeout(timer);
    }

    /** How many of the oldest turns are to be summarized now, 0 for none. */
    chunkSize() {
        let count = this.turns.length >= this.max_messages ? this.summary_chunk_size : 0;
        let left = this.turns.slice(count).reduce((sum, turn) => sum + size(turn), 0);
        // the newest six stay word for word, however long they are
        if (left > this.max_history_chars)
            while (count < this.turns.length - 6 && left > this.max_history_chars * 0.4) left -= size(this.turns[count++]);
        if (count > 0) // go on until turns starts with system/user message
            while (count < this.turns.length && this.turns[count].role === 'assistant') count++;
        return count;
    }

    async compact() {
        const count = this.chunkSize();
        if (count <= 0 || Date.now() < this.retry_at) return;
        const chunk = this.turns.slice(0, count);
        let summarized = false;
        try {
            summarized = await this.summarizeMemories(chunk.map(({ role, content }) => ({ role, content: shortened(content) })));
        } catch (err) {
            console.error('Error summarizing memories:', err);
        }
        if (this.turns[0] !== chunk[0]) return; // cleared meanwhile
        if (!summarized) {
            // they stay in the context, and are asked for again. Only at three times as many are the oldest let go
            this.retry_at = Date.now() + RETRY_MS;
            if (this.turns.length < this.max_messages * 3) return;
            this.unsummarized += chunk.length;
        }
        // from here to the save nothing is awaited: a crash finds the turns in the context or in the file
        this.turns.splice(0, chunk.length);
        this.forgotten += chunk.length;
        this.appendFullHistory(chunk);
        if (this.agent.self_prompter) this.save();
    }

    async save() {
        try {
            const data = {
                memory: this.memory,
                forgotten: this.forgotten,
                unsummarized: this.unsummarized,
                turns: this.turns,
                self_prompting_state: this.agent.self_prompter.state,
                self_prompt: this.agent.self_prompter.isStopped() ? null : this.agent.self_prompter.prompt,
                // the timers that are running, with the time each was set at, so that a restart can start them again
                timers: (this.agent.timers ?? []).map(({ seconds, message, at }) => ({ seconds, message, at }))
            };
            writeSafely(this.memory_fp, JSON.stringify(data, null, 2));
            console.log('Saved memory to:', this.memory_fp);
        } catch (error) {
            // most callers do not wait for this, and an error nobody catches ends the process: the next save is soon
            console.error('Failed to save history:', error);
        }
    }

    load() {
        try {
            if (!existsSync(this.memory_fp)) {
                console.log('No memory file found.');
                return null;
            }
            const data = JSON.parse(readFileSync(this.memory_fp, 'utf8'));
            this.memory = data.memory || '';
            this.turns = data.turns || [];
            this.forgotten = data.forgotten || 0;
            this.unsummarized = data.unsummarized || 0;
            console.log('Loaded memory:', this.memory);
            return data;
        } catch (error) {
            // a file cut off while it was written. It used to end every start, for good: the notes, the facts and
            // the old turns have files of their own, so go on with those, and keep this one for people to look at.
            // Not null: that would tell the agent it has just joined a new world
            console.error('Failed to load history:', error);
            try { renameSync(this.memory_fp, `${this.memory_fp}.broken-${Date.now()}`); } catch { /* still in use */ }
            return {};
        }
    }

    /**
     * Puts what an earlier life knew out of the way, for a start that is not to remember it. It is kept in
     * bots/<name>/earlier/. Left where it was, the notes of the old world were shown in the new one, recall found
     * its coordinates, and the first save wrote over the old memory.
     */
    setAside() {
        const folder = `./bots/${this.name}`;
        const files = ['memory.json', 'notes.json', 'facts.json', 'places.json', 'belongings.json', 'furnaces.json', 'portals.json'].filter(file => existsSync(`${folder}/${file}`));
        if (readdirSync(`${folder}/histories`).length > 0) files.push('histories');
        if (files.length === 0) return;
        const earlier = `${folder}/earlier/${new Date().toISOString().replace(/[:.]/g, '-')}`;
        mkdirSync(earlier, { recursive: true });
        for (const file of files) {
            try { renameSync(`${folder}/${file}`, `${earlier}/${file}`); } catch (err) { console.error(`Could not put the old ${file} aside:`, err.message); }
        }
        mkdirSync(`${folder}/histories`, { recursive: true });
    }

    notes() {
        try { return this._readNotes(); } catch { return {}; }
    }

    _readNotes() {
        const file = `./bots/${this.name}/notes.json`;
        return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    }

    note(key, text) {
        let notes;
        try {
            notes = this._readNotes();
        } catch (err) {
            // taken for no notes at all, this one would be written over all the others
            if (!(err instanceof SyntaxError)) return `Not saved: the notes could not be read just now (${err.message}). Try again.`;
            const file = `./bots/${this.name}/notes.json`;
            renameSync(file, `${file}.broken-${Date.now()}`);
            notes = {};
        }
        const long_key = String(key).length > 60;
        key = String(key).slice(0, 60);
        text = String(text ?? '').trim();
        if (text) notes[key] = text.slice(0, NOTE_CHARS); else delete notes[key];
        if (Object.keys(notes).length > 60) return 'Not saved: 60 notes is the most. Delete one first.';
        const all = Object.entries(notes).reduce((sum, [k, v]) => sum + k.length + v.length, 0);
        if (text && all > ALL_NOTES_CHARS) return `Not saved: all notes together would be ${all} characters, and ${ALL_NOTES_CHARS} is the most. Shorten or delete one first.`;
        writeSafely(`./bots/${this.name}/notes.json`, JSON.stringify(notes, null, 1));
        this.agent.bank?.noted(key, !!text);
        const saved = `Noted (${Object.keys(notes).length} notes).${long_key ? ` The key was too long and is now "${key}".` : ''}`;
        if (text.length <= NOTE_CHARS) return saved;
        return `${saved} It was too long: only the first ${NOTE_CHARS} of ${text.length} characters were kept, up to "...${notes[key].slice(-40)}". Put the rest in a second note.`;
    }

    /**
     * Searches the messages that have left the context, in the files of this and earlier runs of the process.
     * @param {string} text - words that must all be in a message.
     * @returns {string} parts of up to six messages, the newest first, with how long ago each was.
     */
    recall(text) {
        const words = String(text).toLowerCase().split(/\s+/).filter(Boolean);
        if (words.length === 0) return 'Give the words to look for.';
        const folder = `./bots/${this.name}/histories`;
        const files = readdirSync(folder).filter(file => file.endsWith('.json')).map(file => `${folder}/${file}`)
            .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
        const found = [];
        for (const file of files) {
            let turns = [];
            try { turns = JSON.parse(readFileSync(file, 'utf8')); } catch { /* cut off by a crash */ }
            for (const turn of turns.reverse()) {
                if (typeof turn.content !== 'string' || turn.content.startsWith('RECALLED') || /"name"\s*:\s*"recall"/.test(turn.content)) continue;
                const lower = turn.content.toLowerCase();
                if (!words.every(word => lower.includes(word))) continue;
                const at = Math.max(0, lower.indexOf(words[0]) - 120);
                const part = turn.content.slice(at, at + 400).replace(/\s+/g, ' ');
                found.push(`- ${turn.time ? `${duration(Date.now() - turn.time)} ago` : 'some time ago'}, ${turn.role === 'assistant' ? 'you' : turn.role}: ${at ? '...' : ''}${part}${at + 400 < turn.content.length ? '...' : ''}`);
                if (found.length >= 6) break;
            }
            if (found.length >= 6) break;
        }
        if (found.length === 0) return `RECALLED nothing: no older message has all of these words: ${words.join(', ')}. Try fewer or other words.`;
        return `RECALLED, the newest first. This is how it was then, not now:\n${found.join('\n')}`;
    }

    clear() {
        this.turns = [];
        this.memory = '';
        this.cleared++;
    }
}