import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { jobFolderName, createUniqueJobDir } from '../src/job.mjs';

const at = new Date(2026, 11, 22, 13, 50, 12);

test('new task folder uses local task-creation time plus the original filename without its extension', () => {
  assert.equal(
    jobFolderName('D:/ChromeDownload/[TED 泰语] g“摘下面具”.mp4', at),
    '20261222-135012-[TED 泰语] g“摘下面具”',
  );
  const chinese = 'D:/uploads/被困在失去她的那一天，《她死在分手那天》如果注定要分别，那我们为何要相遇？【B站AI影视片段】_哔哩哔哩_bilibili.mp4';
  assert.equal(
    jobFolderName(chinese, at),
    '20261222-135012-被困在失去她的那一天，《她死在分手那天》如果注定要分别，那我们为何要相遇？【B站AI影视片段】_哔哩哔哩_bilibili',
  );
  assert.equal(jobFolderName('C:/a/Episode 1.2.final.mkv', at), '20261222-135012-Episode 1.2.final');
  assert.equal(jobFolderName('C:/a/.env', at), '20261222-135012-.env');
});

test('folder naming only replaces Windows-forbidden characters, trims trailing dots/spaces, and caps long names', () => {
  assert.equal(jobFolderName('C:/a/a:b?c*d<e>f|g"h.mp4', at), '20261222-135012-a_b_c_d_e_f_g_h');
  assert.equal(jobFolderName('C:/a/title... .mp4', at), '20261222-135012-title');
  assert.equal(jobFolderName('C:/a/.mp4', at), '20261222-135012-.mp4');
  const longStem = '长'.repeat(120);
  const name = jobFolderName(`C:/a/${longStem}.mp4`, at);
  assert.equal(name, `20261222-135012-${'长'.repeat(80)}`);
  assert.equal(Array.from(name.slice('20261222-135012-'.length)).length, 80);
});

test('same-second duplicate uploads get deterministic -2/-3 folders without touching existing folders', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voxsub-job-naming-'));
  try {
    const oldTask = path.join(root, '20261220-201650-_TED_g_-42qf');
    fs.mkdirSync(oldTask);
    fs.writeFileSync(path.join(oldTask, 'sentinel.txt'), 'keep', 'utf8');

    const first = createUniqueJobDir(root, 'C:/uploads/视频标题.mp4', at);
    assert.equal(first.jobId, '20261222-135012-视频标题');
    assert.equal(first.jobDir, path.join(root, first.jobId));
    assert.equal(fs.statSync(first.jobDir).isDirectory(), true);
    assert.equal(fs.existsSync(path.join(first.jobDir, 'export')), false, 'directory creation alone does not fabricate export contents');

    const second = createUniqueJobDir(root, 'C:/uploads/视频标题.mkv', at);
    const third = createUniqueJobDir(root, 'C:/uploads/视频标题.mp4', at);
    assert.equal(second.jobId, '20261222-135012-视频标题-2');
    assert.equal(third.jobId, '20261222-135012-视频标题-3');
    assert.notEqual(first.jobDir, second.jobDir);
    assert.notEqual(second.jobDir, third.jobDir);
    assert.equal(fs.readFileSync(path.join(oldTask, 'sentinel.txt'), 'utf8'), 'keep');
    assert.equal(fs.existsSync(oldTask), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
