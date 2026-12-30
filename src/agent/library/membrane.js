// The boundary between generated code and the rest of the process. Everything generated code is given goes
// through it: the bot, the skills, and the packages it can use.
//
// The SES compartment (lockdown.js) keeps generated code away from process, fs and the network. That is not
// enough on its own, because the objects it is handed are the host's own. Given a real host object, generated code
// can put a function of its own where the host will call it, on the object or on a prototype it shares with
// everything else of its class, and the host then calls that function with the real bot, or a socket, as `this`.
//
// So nothing crosses bare, in either direction:
//   - a host object reaches generated code as a proxy. What is read through it is wrapped the same way, so there
//     is no path from it to a bare host object.
//   - an object or function of generated code reaches the host as a proxy too. When the host calls such a
//     function, `this` and the arguments it gets are wrapped first. So a function planted on a host object gets
//     the wrapped bot, never the real one.
//   - going back the way it came, a proxy is taken off again: the host always works with its own real objects.
//
// On top of that:
//   - `blocked` names properties of one object, the bot, that can not be read or written at all.
//   - the prototype of a class can be read but not changed, since every object of the class shares it.
//   - objects marked readOnly, and what is read from them, can not be changed. That is a guard against a model
//     "fixing" shared game data, not a security boundary: copies handed out by host functions are not covered.
//
// Everything a program looks at is wrapped, so a wrapper has to be small: a route planner that asks for 100,000
// blocks makes several times as many. The traps are therefore shared, one set for each direction, and what belongs
// to one object is only which object it is (Handler). With traps of its own each took over 1000 bytes.
//
// What passes bare: primitives, the language's own frozen prototypes (Object.prototype and the like, hardened by
// lockdown). The built-in value types that only work as themselves (Date, RegExp, typed arrays, errors) reach the
// host as a copy: the object itself could be given a method of its own, also later, and the host would call that
// with bare objects. A Map or Set goes as a proxy like everything else, its methods work through one.

import { types } from 'util';

const isObject = (value) => (typeof value === 'object' && value !== null) || typeof value === 'function';

const ERRORS = [EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError];
const typedArrayName = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag).get;

/**
 * The host's own copy of a built-in value of generated code, or null for anything else. What a value is, is asked
 * of the engine and not of its prototype chain: that is the program's to choose, for a function as well.
 */
function copyValue(value) {
    if (types.isDate(value)) return new Date(Date.prototype.getTime.call(value));
    if (types.isRegExp(value)) return new RegExp(String(value.source), String(value.flags));
    if (types.isTypedArray(value)) return new globalThis[typedArrayName.call(value)](value);
    if (types.isArrayBuffer(value)) return new Uint8Array(new Uint8Array(value)).buffer;
    if (!types.isNativeError(value)) return null;
    const copy = new (ERRORS.find(type => value instanceof type) ?? Error)();
    for (const key of ['name', 'message', 'stack', 'code']) {
        let text;
        try { text = value[key]; if (isObject(text)) text = String(text); } catch (err) { continue; } // a getter of its own
        if (text !== undefined && text !== copy[key]) Object.defineProperty(copy, key, { value: text, writable: true, configurable: true, enumerable: false });
    }
    return copy;
}

/** True for the prototype object of a class or constructor function. */
function isClassPrototype(object) {
    const descriptor = Reflect.getOwnPropertyDescriptor(object, 'constructor');
    if (!descriptor || typeof descriptor.value !== 'function') return false;
    try { return descriptor.value.prototype === object; } catch (err) { return false; }
}

/**
 * @param {object} [options]
 * @param {object} [options.guarded] - the object `blocked` applies to: the bot.
 * @param {Iterable<string>} [options.blocked] - properties of it that generated code can not use.
 * @param {string} [options.name] - what to call it in errors.
 * @param {(object: object, prop: string|symbol) => *} [options.instead] - what generated code reads for a property of a
 *   host object in place of the property itself. undefined for the property itself.
 * @param {(value: object) => object} [options.disguise] - what generated code gets to see for a host object, or the object
 *   itself. Given back to the host, it is the real object again.
 * @param {{has: Function}} [options.shared] - the language's own frozen objects, which generated code has anyway: they reach it bare.
 *   As a proxy, Object ran on the real bot whatever it was called with, and gave away its client.
 * @returns {{ wrap: Function, unwrap: Function, readOnly: Function, isGuest: Function }}
 *   wrap(value) is what generated code gets for a host value, unwrap(value) what the host gets for a value from
 *   generated code, readOnly(object) marks a host object as not to be changed and returns it, isGuest(value) says
 *   whether a value the host holds is generated code's.
 */
export function makeMembrane({ guarded = null, blocked = [], name = 'bot', instead = null, disguise = null, shared = new WeakSet() } = {}) {
    blocked = new Set(blocked);
    /** What a blocked name stands for on the guarded object, and nothing else is: its own property, not a method of its class. */
    const isSecret = (value) => {
        if (guarded === null) return false;
        for (const name of blocked) if (Object.hasOwn(guarded, name) && guarded[name] === value) return true;
        return false;
    };
    const isBlockedMethod = (value) => { for (const name of blocked) if (guarded[name] === value) return true; return false; };
    const sealed = new WeakSet();
    const outside = new WeakMap(); // host object -> its proxy, as generated code sees it
    const inside = new WeakMap(); // object of generated code -> its proxy, as the host sees it
    const handlers = new WeakMap(); // proxy, of either kind -> its handler, which knows the real object

    // What the proxies are proxies of: a stand-in, so the proxy invariants never pin the real object's properties.
    // No trap changes a stand-in and none can be got at, so all proxies share these three. A bound function can be
    // called and constructed and has no fixed properties of its own
    const stand_ins = { function: function () {}.bind(), array: [], object: {} };

    const check = (real, prop, writing) => {
        if (real === guarded && blocked.has(prop))
            throw new Error(`${name}.${String(prop)} is not available in generated code.`);
        if (writing && (sealed.has(real) || isClassPrototype(real)))
            throw new TypeError(`Can not change ${String(prop)}: this object is shared and is read-only in generated code.`);
    };

    /**
     * The traps of all proxies in one direction. `this` in them is the handler of the one proxy, and `this.real` the
     * object it stands for. `to` wraps what leaves through it, `from` what enters.
     */
    const makeHandler = (proxies, to, from, is_host) => {
        const guard = is_host ? check : () => {};
        function Handler(real, home) { this.real = real; this.home = home; } // home is what comes back for it: see disguise
        Handler.prototype = {
            __proto__: null,
            is_host,
            get(_target, prop) {
                const real = this.real;
                guard(real, prop, false);
                const value = (is_host ? instead?.(real, prop) : undefined) ?? Reflect.get(real, prop);
                if (is_host && sealed.has(real) && isObject(value)) sealed.add(value);
                return to(value);
            },
            set(_target, prop, value) {
                const real = this.real;
                guard(real, prop, true);
                Reflect.set(real, prop, from(value));
                return true;
            },
            has(_target, prop) {
                const real = this.real;
                if (is_host && real === guarded && blocked.has(prop)) return false;
                return Reflect.has(real, prop);
            },
            deleteProperty(_target, prop) {
                const real = this.real;
                guard(real, prop, true);
                return Reflect.deleteProperty(real, prop);
            },
            defineProperty(_target, prop, descriptor) {
                const real = this.real;
                guard(real, prop, true);
                const copy = { ...descriptor };
                for (const key of ['value', 'get', 'set']) if (key in copy) copy[key] = from(copy[key]);
                return Reflect.defineProperty(real, prop, copy);
            },
            ownKeys(target) {
                const real = this.real;
                const keys = Reflect.ownKeys(real).filter(key => !(is_host && real === guarded && blocked.has(key)));
                for (const key of Reflect.ownKeys(target)) if (!keys.includes(key)) keys.push(key); // an array's length
                return keys;
            },
            getOwnPropertyDescriptor(target, prop) {
                const real = this.real;
                if (is_host && real === guarded && blocked.has(prop)) return undefined;
                const descriptor = Reflect.getOwnPropertyDescriptor(real, prop);
                const fixed = Reflect.getOwnPropertyDescriptor(target, prop);
                if (!descriptor) return fixed;
                const other = is_host ? instead?.(real, prop) : undefined;
                if (other !== undefined) { descriptor.value = other; delete descriptor.get; delete descriptor.set; descriptor.writable = true; }
                for (const key of ['value', 'get', 'set']) if (key in descriptor) descriptor[key] = to(descriptor[key]);
                // proxy invariants: only what the stand-in has as fixed (an array's length) may be reported so
                descriptor.configurable = fixed?.configurable ?? true;
                if (fixed && !fixed.configurable && 'writable' in descriptor) descriptor.writable = fixed.writable;
                return descriptor;
            },
            getPrototypeOf() {
                const real = this.real;
                const proto = Reflect.getPrototypeOf(real);
                // the language's own prototypes are frozen and shared by both sides
                return proto === null || Object.isFrozen(proto) ? proto : to(proto);
            },
            setPrototypeOf() { return false; },
            // freezing a proxy would freeze nothing real, and must not be reported as done
            preventExtensions() { return false; },
            apply(_target, self, args) {
                const real = this.real;
                let result;
                const on = from(self);
                // emit is a method of every emitter and only blocked on this one
                if (is_host && on === guarded && guarded !== null && isBlockedMethod(real)) throw new Error(`${name}.${real.name} is not available in generated code.`);
                try { result = Reflect.apply(real, on, args.map(from)); }
                catch (err) { throw to(err); }
                return to(result);
            },
            construct(_target, args, new_target) {
                const real = this.real;
                let result;
                try { result = Reflect.construct(real, args.map(from), new_target === proxies.get(real) ? real : from(new_target)); }
                catch (err) { throw to(err); }
                return to(result);
            },
        };
        return (real, home = real) => {
            let proxy = proxies.get(real);
            if (proxy) return proxy;
            const handler = new Handler(real, home);
            proxy = new Proxy(typeof real === 'function' ? stand_ins.function : Array.isArray(real) ? stand_ins.array : stand_ins.object, handler);
            proxies.set(real, proxy);
            handlers.set(proxy, handler);
            return proxy;
        };
    };
    const hostProxy = makeHandler(outside, wrap, unwrap, true);
    const guestProxy = makeHandler(inside, unwrap, wrap, false);

    /** A host value, for generated code. */
    function wrap(value) {
        if (!isObject(value)) return value;
        const known = handlers.get(value);
        if (known) return known.is_host ? value : known.real; // already wrapped, or generated code's own, coming home
        if (shared.has(value)) return value;
        // by whatever way it comes: any host function that gives back a property of what it is given would be a way round
        if (!outside.has(value) && isSecret(value)) throw new Error(`This is part of the connection of ${name}, and not available in generated code.`);
        const shown = disguise ? disguise(value) : value;
        return hostProxy(shown, value);
    }

    /**
     * What a promise of generated code comes to, for the host. It is awaited and not given a callback: the promise
     * can have a `then` of its own, and that would be handed unwrap itself, which turns a proxy into the real object.
     */
    async function settled(promise) {
        let value;
        try { value = await promise; }
        catch (err) { throw unwrap(err); }
        return unwrap(value);
    }

    /** A value from generated code, for the host. */
    function unwrap(value) {
        if (!isObject(value)) return value;
        const known = handlers.get(value);
        if (known) return known.is_host ? known.home : value; // the host's own, coming home, or already wrapped
        if (types.isPromise(value)) return settled(value);
        return copyValue(value) ?? guestProxy(value);
    }

    function readOnly(object) {
        if (isObject(object)) sealed.add(object);
        return object;
    }

    return { wrap, unwrap, readOnly, isGuest: (value) => isObject(value) && handlers.get(value)?.is_host === false };
}
