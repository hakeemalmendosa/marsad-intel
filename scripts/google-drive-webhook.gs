/**
 * Marsad Intel v3.0 (مرصد) — Optional Personal Google Drive Webhook (Google Apps Script)
 *
 * Zero-cost background sync running under your personal Google account (avoids Service Account 0GB quota limits).
 *
 * Behavior:
 *   - Cumulative ledgers & memory (.csv, .json, .md) overwrite cleanly in root "Marsad Intel/" folder.
 *   - Visual & executive snapshots (.xlsx, .png) overwrite in root "Marsad Intel/" AND save timestamped
 *     snapshots into "Marsad Intel/Archive/" (auto-pruned after 30 days).
 *
 * Setup (60 seconds):
 *   1. Open https://script.google.com -> New project -> paste this file.
 *   2. Project Settings -> Script Properties -> Add property:
 *        GAS_DRIVE_SECRET = <your-random-secret>
 *   3. Deploy -> New deployment -> Web app -> Execute as: Me -> Who has access: Anyone -> Deploy.
 *   4. Add GAS_DRIVE_WEBHOOK_URL and GAS_DRIVE_SECRET to GitHub Actions Repository Secrets.
 */

var ROOT_FOLDER_NAME = "Marsad Intel";
var ARCHIVE_FOLDER_NAME = "Archive";
var ARCHIVE_RETENTION_DAYS = 30;

function getOrCreateFolder_(parent, name) {
  var iter = parent.getFoldersByName(name);
  if (iter.hasNext()) return iter.next();
  return parent.createFolder(name);
}

function overwriteFile_(folder, filename, blob) {
  var existing = folder.getFilesByName(filename);
  while (existing.hasNext()) {
    existing.next().setTrashed(true);
  }
  return folder.createFile(blob.setName(filename));
}

function shouldArchiveSnapshot_(item) {
  if (typeof item.archive === "boolean") {
    return item.archive;
  }
  var lower = String(item.name || "").toLowerCase();
  return lower.endsWith(".xlsx") || lower.endsWith(".png");
}

function pruneOldArchiveFiles_(archiveFolder, days) {
  var cutoffMs = Date.now() - days * 24 * 3600 * 1000;
  var files = archiveFolder.getFiles();
  var pruned = 0;
  while (files.hasNext()) {
    var f = files.next();
    if (f.getLastUpdated().getTime() < cutoffMs) {
      f.setTrashed(true);
      pruned++;
    }
  }
  return pruned;
}

function doPost(e) {
  try {
    var expectedSecret = PropertiesService.getScriptProperties().getProperty("GAS_DRIVE_SECRET");
    if (!expectedSecret) {
      return jsonResponse_({ ok: false, error: "GAS_DRIVE_SECRET not configured in Script Properties" });
    }

    var payload = JSON.parse(e.postData.contents);
    if (!payload || payload.secret !== expectedSecret) {
      return jsonResponse_({ ok: false, error: "Unauthorized" });
    }

    var rootFolder = getOrCreateFolder_(DriveApp.getRootFolder(), ROOT_FOLDER_NAME);
    var archiveFolder = getOrCreateFolder_(rootFolder, ARCHIVE_FOLDER_NAME);
    var stamp = payload.timestamp_prefix || Utilities.formatDate(new Date(), "UTC", "yyyy-MM-dd_HH00");
    var uploaded = [];

    var files = payload.files || [];
    for (var i = 0; i < files.length; i++) {
      var item = files[i];
      if (!item.name || !item.base64 || !item.mimeType) continue;

      var bytes = Utilities.base64Decode(item.base64);
      var latestBlob = Utilities.newBlob(bytes, item.mimeType, item.name);
      var latestFile = overwriteFile_(rootFolder, item.name, latestBlob);

      var entry = {
        name: item.name,
        latestId: latestFile.getId(),
        latestUrl: latestFile.getUrl(),
        archived: false
      };

      if (shouldArchiveSnapshot_(item)) {
        var archiveName = stamp + "_" + item.name;
        var archiveBlob = Utilities.newBlob(bytes, item.mimeType, archiveName);
        var archiveFile = archiveFolder.createFile(archiveBlob);
        entry.archived = true;
        entry.archiveName = archiveName;
        entry.archiveId = archiveFile.getId();
      }

      uploaded.push(entry);
    }

    var pruned = pruneOldArchiveFiles_(archiveFolder, ARCHIVE_RETENTION_DAYS);
    return jsonResponse_({
      ok: true,
      folderUrl: rootFolder.getUrl(),
      archiveUrl: archiveFolder.getUrl(),
      uploaded: uploaded,
      pruned: pruned
    });
  } catch (err) {
    return jsonResponse_({ ok: false, error: String(err) });
  }
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
