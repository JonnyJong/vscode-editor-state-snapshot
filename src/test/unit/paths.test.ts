import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { isSafeRelativePath, relativePosixPath, stripTrailingSlashes } from '../../core/paths';

test('relativePosixPath resolves files inside a base path', () => {
	assert.equal(relativePosixPath('/home/me/proj', '/home/me/proj/src/a.ts'), 'src/a.ts');
	assert.equal(relativePosixPath('/home/me/proj/', '/home/me/proj/src/a.ts'), 'src/a.ts');
	assert.equal(relativePosixPath('/home/me/proj', '/home/me/proj/'), undefined);
	assert.equal(relativePosixPath('/home/me/proj', '/home/me/proj2/a.ts'), undefined);
	assert.equal(relativePosixPath('/home/me/proj', '/other/a.ts'), undefined);
	assert.equal(relativePosixPath('/', '/a/b.txt'), 'a/b.txt');
	assert.equal(relativePosixPath('/home/me/proj', '/home/me/proj'), undefined);
});

test('relativePosixPath works on windows-style URI paths', () => {
	assert.equal(relativePosixPath('/c:/Users/me/proj', '/c:/Users/me/proj/src/a.ts'), 'src/a.ts');
	assert.equal(relativePosixPath('/c:/Users/me/proj', '/d:/proj/src/a.ts'), undefined);
});

test('stripTrailingSlashes keeps the root slash semantics intact', () => {
	assert.equal(stripTrailingSlashes('/a/b///'), '/a/b');
	assert.equal(stripTrailingSlashes('///'), '');
});

test('isSafeRelativePath rejects escaping or empty segments', () => {
	assert.equal(isSafeRelativePath('src/a.ts'), true);
	assert.equal(isSafeRelativePath(''), false);
	assert.equal(isSafeRelativePath('/abs/path'), false);
	assert.equal(isSafeRelativePath('../escape'), false);
	assert.equal(isSafeRelativePath('a/../b'), false);
	assert.equal(isSafeRelativePath('a//b'), false);
	assert.equal(isSafeRelativePath('./a'), false);
});
