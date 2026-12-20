/**
 * Stage every export artifact in a sibling folder, then swap the whole folder
 * into place. A half-finished export must never overwrite the last good one.
 */

import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function busyError(exportDir, stagingDir, cause) {
  const detail = cause?.code || cause?.message || cause || 'unknown error';
  const err = new Error(
    `导出失败：旧导出目录正被其他程序占用，无法替换「${exportDir}」（${detail}）。`
    + '旧版导出保持不动；'
    + `本次生成的新版已完整保留在：${stagingDir}。`
    + '请关闭正在播放或打开导出视频的程序（如迅雷影音等播放器、资源管理器预览），然后重新导出。',
  );
  err.code = 'EXPORT_TARGET_BUSY';
  err.cause = cause;
  err.exportDir = exportDir;
  err.stagingDir = stagingDir;
  err.keepExportStaging = true;
  return err;
}

/**
 * Create a fresh staging folder next to `exportDir` and copy the previous
 * export into it, so unrelated files in the export folder survive the swap.
 * Failed copies leave no staging folder behind.
 */
export function beginExportStaging(exportDir) {
  const parent = path.dirname(exportDir);
  fs.mkdirSync(parent, { recursive: true });
  const stagingDir = fs.mkdtempSync(path.join(parent, `export-staging-${stamp()}-`));
  try {
    if (fs.existsSync(exportDir)) fs.cpSync(exportDir, stagingDir, { recursive: true });
  } catch (cause) {
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup; the last good export is untouched either way.
    }
    const err = new Error(
      `导出失败：无法读取旧导出目录「${exportDir}」（${cause?.code || cause?.message || cause}）。`
      + '旧版导出保持不动，请关闭占用导出文件的程序后重新导出。',
    );
    err.code = 'EXPORT_TARGET_BUSY';
    err.cause = cause;
    err.exportDir = exportDir;
    throw err;
  }
  return stagingDir;
}

/**
 * Swap a complete staging folder into `exportDir`.
 *
 * Windows refuses to rename a directory while one of its files is held open
 * without delete sharing (e.g. a video player). In that case the old export
 * is untouched, `stagingDir` stays available, and the thrown error carries
 * `keepExportStaging = true` plus both paths for the caller/UI.
 */
export function publishExportStaging(stagingDir, exportDir) {
  if (!fs.existsSync(stagingDir)) throw new Error(`export staging folder not found: ${stagingDir}`);

  if (!fs.existsSync(exportDir)) {
    try {
      fs.renameSync(stagingDir, exportDir);
    } catch (cause) {
      throw busyError(exportDir, stagingDir, cause);
    }
    return;
  }

  const parent = path.dirname(exportDir);
  const backupDir = path.join(
    parent,
    `.export-backup-${stamp()}-${process.pid}-${randomBytes(3).toString('hex')}`,
  );
  try {
    fs.renameSync(exportDir, backupDir);
  } catch (cause) {
    throw busyError(exportDir, stagingDir, cause);
  }

  try {
    fs.renameSync(stagingDir, exportDir);
  } catch (cause) {
    try {
      fs.renameSync(backupDir, exportDir);
    } catch (rollbackError) {
      const err = new Error(
        `导出失败：无法安装新版导出，也无法自动恢复旧导出（${cause?.code || cause?.message || cause}）。`
        + `旧版导出目录暂存在：${backupDir}；本次生成的新版完整保留在：${stagingDir}。`
        + '请关闭占用导出文件的程序后重试，并保留这两个目录。',
      );
      err.code = 'EXPORT_ROLLBACK_FAILED';
      err.cause = cause;
      err.rollbackError = rollbackError;
      err.exportDir = exportDir;
      err.backupDir = backupDir;
      err.stagingDir = stagingDir;
      err.keepExportStaging = true;
      throw err;
    }
    throw busyError(exportDir, stagingDir, cause);
  }

  try {
    fs.rmSync(backupDir, { recursive: true, force: true });
  } catch {
    // A leftover hidden backup is harmless; never fail a published export.
  }
}
