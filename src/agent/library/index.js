import * as skills from './skills.js';
import * as world from './world.js';


export function docHelper(functions, module_name) {
    let docArray = [];
    for (let skillFunc of functions) {
        let str = skillFunc.toString();
        if (typeof skillFunc !== 'function') continue;
        str = str.replace(/(^|\s)\*\/(?=\s)/, '$1**/');
        if (!str.substring(0, 400).includes('/**')) { // not documented inside: name and parameters
            const head = str.match(/\(([\s\S]*?)\)\s*(?:=>|\{)/)?.[1].replace(/\s+/g, ' ') ?? '';
            docArray.push(`${module_name}.${skillFunc.name}\n(${head}) no docs`);
            continue;
        }
        if (str.includes('/**')) {
            let docEntry = `${module_name}.${skillFunc.name}\n`;
            docEntry += str.substring(str.indexOf('/**') + 3, str.indexOf('**/')).trim();
            docArray.push(docEntry);
        }
    }
    return docArray;
}

// maps each documented function, like 'skills.placeBlock', to its call signature and the first line of its docs
export function getSkillSignatures() {
    let signatures = {};
    for (let [module_name, module] of [['skills', skills], ['world', world]]) {
        for (let skillFunc of Object.values(module)) {
            if (typeof skillFunc !== 'function') continue;
            let str = skillFunc.toString();
            if (!str.substring(0, 400).includes('/**')) { // listed by docHelper as well, by name and parameters
                const [head] = docHelper([skillFunc], module_name);
                signatures[`${module_name}.${skillFunc.name}`] = head.replace('\n', '').replace(/ no docs$/, ': no docs');
                continue;
            }
            let params = str.substring(str.indexOf('(') + 1, str.indexOf(') {'));
            let doc = str.substring(str.indexOf('/**') + 3, str.indexOf('**/'));
            let summary = doc.split('\n').map(line => line.replace(/^\s*\*?\s*/, '')).find(line => line.length > 0 && !line.startsWith('@')) || '';
            signatures[`${module_name}.${skillFunc.name}`] = `${module_name}.${skillFunc.name}(${params}): ${summary}`;
        }
    }
    return signatures;
}

export function getSkillDocs() {
    let docArray = [];
    docArray = docArray.concat(docHelper(Object.values(skills), 'skills'));
    docArray = docArray.concat(docHelper(Object.values(world), 'world'));
    return docArray;
}
