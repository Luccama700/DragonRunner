import Anthropic from '@anthropic-ai/sdk';
import { Stream } from '@anthropic-ai/sdk/core/streaming';
import { strictFormat } from '../utils/text.js';
import { getKey } from '../utils/keys.js';

export class Claude {
    static prefix = 'anthropic';
    // how long nothing may come while an answer is streamed. Thinking is not heard, so this has to be longer than any
    // thinking before a move (the longest seen was 37 s); the long answers, programs, are not streamed
    silence_ms = 150000;
    streams = true; // sendRequest takes a function that is given the text as it grows
    constructor(model_name, url, params) {
        this.model_name = model_name;
        this.params = params || {};

        let config = {};
        if (url)
            config.baseURL = url;
        
        config.apiKey = getKey('ANTHROPIC_API_KEY');

        this.anthropic = new Anthropic(config);
    }

    /** on_text, if given, is called with all of the text there is so far each time some more has come. */
    async sendRequest(turns, systemMessage, on_text = null) {
        for (let wait = 5; ; wait = Math.min(wait * 2, 120)) {
            const res = await this.sendOnce(turns, systemMessage, on_text);
            if (res !== 'My brain disconnected, try again.') return res;
            console.warn(`The model did not answer, asking again in ${wait} s.`);
            await new Promise(r => setTimeout(r, wait * 1000));
        }
    }

    async sendOnce(turns, systemMessage, on_text = null) {
        const messages = strictFormat(turns);
        let res = null;
        try {
            console.log(`Awaiting anthropic response from ${this.model_name}...`)
            if (!this.params.max_tokens) {
                if (this.params.thinking?.budget_tokens) {
                    this.params.max_tokens = this.params.thinking.budget_tokens + 1000;
                    // max_tokens must be greater than thinking.budget_tokens
                } else {
                    // newer models think by default and thinking counts toward max_tokens, so leave room for it
                    this.params.max_tokens = 16000;
                }
            }
            const body = () => ({
                model: this.model_name || "claude-sonnet-4-6",
                system: systemMessage,
                messages: messages,
                ...(this.params || {})
            });
            const request = async () => {
                if (!on_text) return await this.anthropic.messages.create(body());
                const response = await this.anthropic.messages.create({ ...body(), stream: true }).asResponse();
                // a proxy in between may not stream, and answers in one piece
                if (!/event-stream/.test(response.headers.get('content-type') ?? '')) return await response.json();
                let text = '', stop_reason = null;
                // the client times a request only until the headers are there: one that goes silent after them is given up here
                const quiet = new AbortController(), events = Stream.fromSSEResponse(response, quiet)[Symbol.asyncIterator]();
                for (;;) {
                    let timer;
                    const silent = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The answer stopped coming.')), this.silence_ms); });
                    let next;
                    try {
                        const read = events.next();
                        read.catch(() => {}); // when it fails after it was given up
                        next = await Promise.race([read, silent]);
                    } catch (err) { quiet.abort(); throw err; } finally { clearTimeout(timer); }
                    if (next.done) break;
                    const event = next.value;
                    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') on_text(text += event.delta.text);
                    else if (event.type === 'message_delta') stop_reason = event.delta.stop_reason ?? stop_reason;
                }
                if (!stop_reason) throw new Error('The answer broke off.');
                return { content: [{ type: 'text', text }], stop_reason };
            };
            let resp;
            try {
                resp = await request();
            } catch (err) {
                // older models allow fewer output tokens, the error says how many
                const model_max = err.message?.match(/max_tokens: \d+ > (\d+)/)?.[1];
                if (!model_max) throw err;
                this.params.max_tokens = parseInt(model_max);
                resp = await request();
            }

            console.log('Received.')
            if (resp.stop_reason === 'max_tokens') {
                console.warn(`Response was cut off at max_tokens (${this.params.max_tokens}). Raise it with params.max_tokens in the profile.`);
            }
            // get first content of type text
            const textContent = resp.content.find(content => content.type === 'text');
            if (textContent) {
                res = textContent.text;
            } else {
                // an empty response is treated as having nothing to say
                console.warn('No text content found in the response.');
                res = '';
            }
        }
        catch (err) {
            if (err.message.includes("does not support image input")) {
                res = "Vision is only supported by certain models.";
            } else {
                res = "My brain disconnected, try again.";
            }
            console.log(err);
        }
        return res;
    }

    async sendVisionRequest(turns, systemMessage, imageBuffer) {
        const imageMessages = [...turns];
        imageMessages.push({
            role: "user",
            content: [
                {
                    type: "text",
                    text: systemMessage
                },
                {
                    type: "image",
                    source: {
                        type: "base64",
                        media_type: "image/jpeg",
                        data: imageBuffer.toString('base64')
                    }
                }
            ]
        });

        return this.sendRequest(imageMessages, systemMessage);
    }

    async embed(text) {
        throw new Error('Embeddings are not supported by Claude.');
    }
}
