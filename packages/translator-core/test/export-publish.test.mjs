import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beginExportStaging, publishExportStaging } from '../src/export-publish.mjs';

function setup(t) {
  const jobDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-export-publish-'));
  const exportDir = path.join(jobDir, 'export');
  fs.mkdirSync(exportDir, { recursive: true });
  t.after(() => fs.rmSync(jobDir, { recursive: true, force: true }));
  return { jobDir, exportDir };
}

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
}

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

test('publishes a first export only after it is complete', (t) => {
  const { jobDir, exportDir } = setup(t);
  fs.rmSync(exportDir, { recursive: true });

  const stagingDir = beginExportStaging(exportDir);
  assert.equal(path.dirname(stagingDir), jobDir);
  assert.equal(fs.existsSync(exportDir), false);
  write(path.join(stagingDir, '02_translated_hardsub.mp4'), 'new-video');
  write(path.join(stagingDir, '03_original.srt'), 'new-srt');

  publishExportStaging(stagingDir, exportDir);

  assert.equal(read(path.join(exportDir, '02_translated_hardsub.mp4')), 'new-video');
  assert.equal(read(path.join(exportDir, '03_original.srt')), 'new-srt');
  assert.equal(fs.existsSync(stagingDir), false);
});

test('replaces the export as a whole and preserves unrelated files', (t) => {
  const { jobDir, exportDir } = setup(t);
  write(path.join(exportDir, '02_translated_hardsub.mp4'), 'old-video');
  write(path.join(exportDir, '03_original.srt'), 'old-srt');
  write(path.join(exportDir, '我的备注.txt'), 'keep me');
  write(path.join(exportDir, 'notes', 'keep.txt'), 'keep nested');

  const stagingDir = beginExportStaging(exportDir);
  assert.equal(read(path.join(stagingDir, '我的备注.txt')), 'keep me');
  write(path.join(stagingDir, '02_translated_hardsub.mp4'), 'new-video');
  write(path.join(stagingDir, '04_translated.srt'), 'new-translated');

  publishExportStaging(stagingDir, exportDir);

  assert.equal(read(path.join(exportDir, '02_translated_hardsub.mp4')), 'new-video');
  assert.equal(read(path.join(exportDir, '04_translated.srt')), 'new-translated');
  assert.equal(read(path.join(exportDir, '03_original.srt')), 'old-srt');
  assert.equal(read(path.join(exportDir, '我的备注.txt')), 'keep me');
  assert.equal(read(path.join(exportDir, 'notes', 'keep.txt')), 'keep nested');
  assert.deepEqual(fs.readdirSync(jobDir), ['export']);
});

test('keeps the old export untouched and keeps the staged folder when the target is locked', (t) => {
  const { jobDir, exportDir } = setup(t);
  write(path.join(exportDir, '02_translated_hardsub.mp4'), 'old-video');
  const stagingDir = beginExportStaging(exportDir);
  write(path.join(stagingDir, '02_translated_hardsub.mp4'), 'new-video');
  write(path.join(stagingDir, 'manifest.json'), '{"new":true}');

  const realRename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (path.resolve(from) === exportDir) {
      const err = new Error('EPERM: operation not permitted');
      err.code = 'EPERM';
      throw err;
    }
    return realRename(from, to);
  };
  try {
    assert.throws(
      () => publishExportStaging(stagingDir, exportDir),
      (err) => {
        assert.equal(err.code, 'EXPORT_TARGET_BUSY');
        assert.equal(err.keepExportStaging, true);
        assert.equal(err.stagingDir, stagingDir);
        assert.equal(err.exportDir, exportDir);
        assert.equal(err.cause.code, 'EPERM');
        assert.match(err.message, /占用/);
        assert.match(err.message, /旧版导出保持不动/);
        assert.ok(err.message.includes(stagingDir));
        return true;
      },
    );
  } finally {
    fs.renameSync = realRename;
  }

  assert.equal(read(path.join(exportDir, '02_translated_hardsub.mp4')), 'old-video');
  assert.equal(read(path.join(stagingDir, '02_translated_hardsub.mp4')), 'new-video');
  assert.equal(read(path.join(stagingDir, 'manifest.json')), '{"new":true}');
  assert.equal(fs.existsSync(path.join(exportDir, 'manifest.json')), false);
  assert.deepEqual(fs.readdirSync(jobDir).sort(), ['export', path.basename(stagingDir)].sort());
});

test('rolls the old export back when installing the staged folder fails', (t) => {
  const { jobDir, exportDir } = setup(t);
  write(path.join(exportDir, '02_translated_hardsub.mp4'), 'old-video');
  const stagingDir = beginExportStaging(exportDir);
  write(path.join(stagingDir, '02_translated_hardsub.mp4'), 'new-video');

  const realRename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (path.resolve(from) === stagingDir && path.resolve(to) === exportDir) {
      const err = new Error('EPERM: synthetic install failure');
      err.code = 'EPERM';
      throw err;
    }
    return realRename(from, to);
  };
  try {
    assert.throws(
      () => publishExportStaging(stagingDir, exportDir),
      (err) => err.code === 'EXPORT_TARGET_BUSY' && err.keepExportStaging === true,
    );
  } finally {
    fs.renameSync = realRename;
  }

  assert.equal(read(path.join(exportDir, '02_translated_hardsub.mp4')), 'old-video');
  assert.equal(read(path.join(stagingDir, '02_translated_hardsub.mp4')), 'new-video');
  assert.deepEqual(fs.readdirSync(jobDir).sort(), ['export', path.basename(stagingDir)].sort());
});

test('removes the staging folder when the old export cannot be read', (t) => {
  const { jobDir, exportDir } = setup(t);
  write(path.join(exportDir, '02_translated_hardsub.mp4'), 'old-video');

  const realCp = fs.cpSync;
  fs.cpSync = () => {
    const err = new Error('EBUSY: resource busy or locked');
    err.code = 'EBUSY';
    throw err;
  };
  try {
    assert.throws(() => beginExportStaging(exportDir), (err) => {
      assert.equal(err.code, 'EXPORT_TARGET_BUSY');
      assert.match(err.message, /旧版导出保持不动/);
      assert.equal(err.cause.code, 'EBUSY');
      return true;
    });
  } finally {
    fs.cpSync = realCp;
  }

  assert.equal(read(path.join(exportDir, '02_translated_hardsub.mp4')), 'old-video');
  assert.deepEqual(fs.readdirSync(jobDir), ['export']);
});
