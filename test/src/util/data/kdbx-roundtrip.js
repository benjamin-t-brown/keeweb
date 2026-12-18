import * as kdbxweb from 'kdbxweb';
import { expect } from 'chai';
import demoFileData from 'demo.kdbx';

function countEntries(group) {
    let count = group.entries.length;
    for (const child of group.groups) {
        count += countEntries(child);
    }
    return count;
}

function findEntryByTitle(group, title) {
    for (const entry of group.entries) {
        if (entry.fields.get('Title') === title) {
            return entry;
        }
    }
    for (const child of group.groups) {
        const found = findEntryByTitle(child, title);
        if (found) {
            return found;
        }
    }
    return null;
}

describe('Kdbx round-trip', () => {
    it('loads, edits, saves, and reloads the demo vault', async () => {
        const credentials = new kdbxweb.Credentials(
            kdbxweb.ProtectedValue.fromString('demo')
        );
        const original = kdbxweb.ByteUtils.arrayToBuffer(
            kdbxweb.ByteUtils.base64ToBytes(demoFileData)
        );
        const db = await kdbxweb.Kdbx.load(original, credentials);
        const entryCount = countEntries(db.groups[0]);
        expect(entryCount).to.be.greaterThan(0);

        const entry = findEntryByTitle(db.groups[0], 'My MacBook');
        expect(entry).to.not.equal(null);
        entry.fields.set('Notes', 'round-trip test');

        const saved = await db.save();
        const reloaded = await kdbxweb.Kdbx.load(saved, credentials);
        expect(countEntries(reloaded.groups[0])).to.equal(entryCount);
        const reloadedEntry = findEntryByTitle(reloaded.groups[0], 'My MacBook');
        expect(reloadedEntry).to.not.equal(null);
        expect(reloadedEntry.fields.get('Notes')).to.equal('round-trip test');
    });
});
