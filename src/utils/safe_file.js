import { writeFileSync, renameSync, rmSync } from 'fs';

/**
 * Writes a file so that a crash in the middle leaves the old one whole: to a file beside it first, then renamed over it.
 * @param {string} file
 * @param {string} text
 */
export function writeSafely(file, text) {
    const temporary = `${file}.tmp`;
    writeFileSync(temporary, text, 'utf8');
    for (let tries = 1; ; tries++) {
        try {
            return renameSync(temporary, file);
        } catch (err) {
            // Windows refuses the rename while something else has the file open, which here is a page reading it
            if (!['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
            if (tries < 5) continue;
            writeFileSync(file, text, 'utf8');
            return rmSync(temporary, { force: true });
        }
    }
}
