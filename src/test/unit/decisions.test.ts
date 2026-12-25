import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { decideAutoSave, decideManualSave, decideStartup } from '../../core/decisions';

test('decideAutoSave: no file -> write; acknowledged file -> write; identical -> noop', () => {
	const base = { candidateHash: 'new', lastSeenHash: 'old', onConflict: 'skip' as const };
	assert.equal(decideAutoSave({ ...base, diskHash: undefined }), 'write');
	assert.equal(decideAutoSave({ ...base, diskHash: 'old' }), 'write');
	assert.equal(decideAutoSave({ ...base, diskHash: 'new' }), 'noop');
});

test('decideAutoSave: external change uses onConflict', () => {
	const base = { candidateHash: 'new', diskHash: 'external', lastSeenHash: 'old' };
	assert.equal(decideAutoSave({ ...base, onConflict: 'skip' }), 'skip-conflict');
	assert.equal(decideAutoSave({ ...base, onConflict: 'overwrite' }), 'overwrite-conflict');
	assert.equal(decideAutoSave({ ...base, onConflict: 'prompt' }), 'prompt-conflict');
	// A client without any acknowledged hash still treats an existing file as external.
	assert.equal(decideAutoSave({ candidateHash: 'new', diskHash: 'external', onConflict: 'skip' }), 'skip-conflict');
});

test('decideManualSave: confirm only when the file changed externally', () => {
	assert.equal(decideManualSave({ candidateHash: 'new', lastSeenHash: 'old' }), 'write');
	assert.equal(decideManualSave({ candidateHash: 'new', diskHash: 'old', lastSeenHash: 'old' }), 'write');
	assert.equal(decideManualSave({ candidateHash: 'new', diskHash: 'new', lastSeenHash: 'old' }), 'noop');
	assert.equal(decideManualSave({ candidateHash: 'new', diskHash: 'external', lastSeenHash: 'old' }), 'confirm-overwrite');
	assert.equal(decideManualSave({ candidateHash: 'new', diskHash: 'external' }), 'confirm-overwrite');
});

test('decideStartup: happy paths', () => {
	const base = { mode: 'prompt' as const, promptOnFirstRun: true };
	assert.equal(decideStartup(base), 'none');
	assert.equal(decideStartup({ ...base, diskHash: 'd', lastSeenHash: 'd' }), 'none');
	assert.equal(decideStartup({ ...base, diskHash: 'd', lastSeenHash: 'old' }), 'prompt');
	assert.equal(decideStartup({ ...base, diskHash: 'd', lastSeenHash: 'old', currentHash: 'd' }), 'ack');
	assert.equal(decideStartup({ ...base, diskHash: 'd', lastSeenHash: 'old', currentHash: 'cur' }), 'prompt');
});

test('decideStartup: first run and modes', () => {
	const base = { diskHash: 'd', mode: 'prompt' as const, promptOnFirstRun: true };
	assert.equal(decideStartup(base), 'prompt');
	assert.equal(decideStartup({ ...base, promptOnFirstRun: false }), 'ack');
	assert.equal(decideStartup({ diskHash: 'd', mode: 'auto', promptOnFirstRun: true }), 'load');
	assert.equal(decideStartup({ diskHash: 'd', mode: 'auto', promptOnFirstRun: false }), 'ack');
	assert.equal(decideStartup({ diskHash: 'd', mode: 'off', promptOnFirstRun: true }), 'none');
	assert.equal(decideStartup({ diskHash: 'd', mode: 'off', lastSeenHash: 'old', promptOnFirstRun: true }), 'none');
});
