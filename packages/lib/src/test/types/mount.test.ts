import { describe, expect, test } from 'bun:test';
import type { S3Config } from '../../types/mount';
import { isS3ConfigValid, keepsSavedSecret, missingS3Fields, s3ConfigView, toS3Draft } from '../../types/mount';

const SAVED: S3Config = {
    endpoint: 'https://s3.example.com',
    bucket: 'eigen-backups',
    prefix: '',
    accessKeyId: 'AKIA1',
    secretAccessKey: 'secret',
};

describe('keepsSavedSecret', () => {
    test('keeps it for the same key, endpoint, bucket and prefix, whatever the region', () => {
        expect(keepsSavedSecret({ ...SAVED, secretAccessKey: '', region: 'eu' }, SAVED)).toBe(true);
    });

    test('never sends it to another key, endpoint, bucket or prefix', () => {
        expect(keepsSavedSecret({ ...SAVED, accessKeyId: 'AKIA2' }, SAVED)).toBe(false);
        expect(keepsSavedSecret({ ...SAVED, endpoint: 'https://evil.example.com' }, SAVED)).toBe(false);
        expect(keepsSavedSecret({ ...SAVED, bucket: 'other' }, SAVED)).toBe(false);
        expect(keepsSavedSecret({ ...SAVED, prefix: 'nightly' }, SAVED)).toBe(false);
    });
});

describe('s3ConfigView', () => {
    test('holds every field but the secret, and whether one is saved', () => {
        const view = s3ConfigView({ ...SAVED, region: 'eu' });
        const { secretAccessKey: _, ...fields } = SAVED;
        expect(view).toEqual({ ...fields, region: 'eu', secretSaved: true });
        expect(Object.keys(view)).not.toContain('secretAccessKey');
        expect(s3ConfigView({ ...SAVED, secretAccessKey: '' }).secretSaved).toBe(false);
    });

    test('becomes a draft whose blank secret keeps the saved one', () => {
        const draft = toS3Draft(s3ConfigView(SAVED));
        expect(draft).toEqual({ ...SAVED, secretAccessKey: '' });
        expect(keepsSavedSecret(draft, s3ConfigView(SAVED))).toBe(true);
    });
});

describe('isS3ConfigValid', () => {
    test('takes a blank secret only where the server keeps the saved one', () => {
        const blank = { ...SAVED, secretAccessKey: '' };
        const saved = s3ConfigView(SAVED);
        expect(isS3ConfigValid(blank)).toBe(false);
        expect(isS3ConfigValid(blank, saved)).toBe(true);
        expect(isS3ConfigValid({ ...blank, prefix: 'moved' }, saved)).toBe(false);
        expect(isS3ConfigValid(blank, { ...saved, secretSaved: false })).toBe(false);
    });
});

describe('missingS3Fields', () => {
    test('names the empty fields a config needs, in form order, and never the prefix or region', () => {
        expect(missingS3Fields({ ...SAVED, endpoint: '', accessKeyId: '', secretAccessKey: '' })).toEqual([
            'endpoint',
            'accessKeyId',
            'secretAccessKey',
        ]);
        expect(missingS3Fields({ ...SAVED, secretAccessKey: '' }, s3ConfigView(SAVED))).toEqual([]);
    });
});
