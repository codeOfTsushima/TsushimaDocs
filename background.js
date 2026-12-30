// background.js — Manifest V3 service worker
// Captured URLs are stored in storage.session so they survive service-worker suspension.

const STORAGE_PREFIX = "capturedDocs:";
const MAX_DOCS_PER_TAB = 300;
const writeQueues = new Map();
const PDF_PATTERN = /\.pdf(?:[?#]|$)/i;
const PPT_PATTERN = /\.(?:pptx?|ppsx?|potx?|odp)(?:[?#]|$)/i;

function getFileType(url) {
  if (typeof url !== "string" || !url) return null;

  if (
    PDF_PATTERN.test(url) ||
    /(?:filetype|type|format)=pdf/i.test(url) ||
    /[?&](?:file|url|src|path)=[^&]*\.pdf/i.test(url)
  ) {
    return "pdf";
  }

  if (
    PPT_PATTERN.test(url) ||
    /(?:filetype|type|format)=pptx?/i.test(url) ||
    /[?&](?:file|url|src|path)=[^&]*\.(?:pptx?|ppsx?|potx?|odp)/i.test(url)
  ) {
    return "ppt";
  }

  return null;
}

function getTypeFromMime(mime) {
  const value = (mime || "").toLowerCase();
  if (value.includes("application/pdf")) return "pdf";
  if (
    value.includes("powerpoint") ||
    value.includes("presentation") ||
    value.includes("officedocument.presentationml")
  ) return "ppt";
  return null;
}

function safeDecode(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}
function safeDownloadName(value, fileType) {
  const extension = fileType === "ppt" ? ".pptx" : ".pdf";

  let name = typeof value === "string" ? value : "document";

  name = name
    .replace(/[\\/:*?"<>|\u0000-\u001F]/g, "_")
    .replace(/\.(pdf|pptx?|ppsx?|potx?|odp)$/i, "")
    .trim()
    .replace(/[. ]+$/g, "")
    .slice(0, 100);

  return (name || "document") + extension;
}
function labelFromUrl(url) {
  try {
    const name = new URL(url).pathname.split("/").pop();
    return name ? safeDecode(name) : "Document";
  } catch {
    return "Document";
  }
}

async function storeDoc(tabId, url, fileType, label) {
  if (!Number.isInteger(tabId) || tabId < 0) return;
  if (typeof url !== "string" || !isValidDownloadUrl(url)) return;

  const resolvedType =
    ["pdf", "ppt"].includes(fileType)
      ? fileType
      : getFileType(url);

  if (!resolvedType) return;

  const key = STORAGE_PREFIX + tabId;
  const previous = writeQueues.get(tabId) || Promise.resolve();

  const next = previous.then(async () => {
    const stored = await chrome.storage.session.get(key);
    const docs = Array.isArray(stored[key])
      ? stored[key].filter(doc => doc && typeof doc.url === "string")
      : [];

    const existing = docs.findIndex(doc => doc.url === url);

    const doc = {
      url,
      label: label || labelFromUrl(url),
      source: "network",
      fileType: resolvedType
    };

    if (existing >= 0) {
      docs[existing] = { ...docs[existing], ...doc };
    } else {
      docs.push(doc);
    }

    await chrome.storage.session.set({
      [key]: docs.slice(-MAX_DOCS_PER_TAB)
    });
  }).catch(error => {
    console.warn("Could not store captured document:", error);
  });

  writeQueues.set(tabId, next);
  await next;

  if (writeQueues.get(tabId) === next) {
    writeQueues.delete(tabId);
  }
}

chrome.webRequest.onCompleted.addListener(
  details => {
    if (!details.url || details.tabId < 0) return;
    const type = getFileType(details.url);
    if (type) void storeDoc(details.tabId, details.url, type);
  },
  { urls: ["<all_urls>"] }
);

chrome.webRequest.onHeadersReceived.addListener(
  details => {
    if (!details.url || details.tabId < 0) return;
    const headers = details.responseHeaders || [];
    const contentType = headers.find(
  h => typeof h?.name === "string" &&
       h.name.toLowerCase() === "content-type"
);

const disposition = headers.find(
  h => typeof h?.name === "string" &&
       h.name.toLowerCase() === "content-disposition"
);

    let type = getTypeFromMime(contentType && contentType.value);
    let filename = null;

    if (disposition && disposition.value) {
      const match = disposition.value.match(/filename\*?\s*=\s*(?:UTF-8''|")?([^";]+)/i);
      if (match) {
        filename = safeDecode(match[1].trim().replace(/^["']|["']$/g, ""));
        const ext = filename.toLowerCase().split(".").pop();
        if (ext === "pdf") type = "pdf";
        else if (["ppt", "pptx", "pps", "ppsx", "pot", "potx", "odp"].includes(ext)) type = "ppt";
      }
    }

    if (type) void storeDoc(details.tabId, details.url, type, filename);
  },
  { urls: ["<all_urls>"] },
  ["responseHeaders"]
);

chrome.tabs.onRemoved.addListener(tabId => {
  const key = STORAGE_PREFIX + tabId;
  const previous = writeQueues.get(tabId) || Promise.resolve();

  const next = previous.then(async () => {
    await chrome.storage.session.remove(key);
  });

  writeQueues.set(tabId, next);

  void next
    .catch(error => {
      console.warn("Could not clean up closed tab:", error);
    })
    .finally(() => {
      if (writeQueues.get(tabId) === next) {
        writeQueues.delete(tabId);
      }
    });
});
// Handle navigation and clear documents from the previous page.
async function handleTabNavigation(tabId) {
  if (!Number.isInteger(tabId) || tabId < 0) return;

  const key = STORAGE_PREFIX + tabId;
  const previous = writeQueues.get(tabId) || Promise.resolve();

  const next = previous.then(async () => {
    await chrome.storage.session.remove(key);
  });

  writeQueues.set(tabId, next);

  try {
    await next;
  } catch (error) {
    console.warn("Could not clear captured documents:", error);
  } finally {
    if (writeQueues.get(tabId) === next) {
      writeQueues.delete(tabId);
    }
  }

  chrome.tabs.sendMessage(
    tabId,
    { action: "PAGE_NAVIGATED" },
    () => {
      void chrome.runtime.lastError;
    }
  );
}

// Detect normal page navigation.
chrome.webNavigation.onCommitted.addListener(details => {
  if (details.frameId !== 0) return;

  void handleTabNavigation(details.tabId);
});

// Detect SPA navigation through History API.
chrome.webNavigation.onHistoryStateUpdated.addListener(details => {
  if (details.frameId !== 0) return;

  void handleTabNavigation(details.tabId);
});

// Detect hash-based navigation.
chrome.webNavigation.onReferenceFragmentUpdated.addListener(details => {
  if (details.frameId !== 0) return;

  void handleTabNavigation(details.tabId);
});
function isValidDownloadUrl(value) {
  if (typeof value !== "string" || !value.trim()) return false;

  try {
    const parsed = new URL(value);

    return (
      ["http:", "https:"].includes(parsed.protocol) &&
      Boolean(parsed.hostname) &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}
function isTrustedExtensionMessage(sender) {
  return sender.id === chrome.runtime.id;
}
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
    sendResponse({
      ok: false,
      error: "Invalid message."
    });
    return false;
  }
    if (!isTrustedExtensionMessage(sender)) {
    sendResponse({
      success: false,
      error: "Unauthorized message sender"
    });
    return false;
  }
  if (msg.action === "GET_CAPTURED_PDFS") {
    const tabId = msg.tabId;

    if (!Number.isInteger(tabId) || tabId < 0) {
     sendResponse({
    pdfs: [],
    error: "Invalid tab ID."
  });
  return false;
}
    chrome.storage.session.get(STORAGE_PREFIX + tabId)
      .then(result => {
  const docs = result[STORAGE_PREFIX + tabId];

  sendResponse({
    pdfs: Array.isArray(docs) ? docs : []
  });
})
      .catch(error => sendResponse({ pdfs: [], error: error.message }));
    return true;
  }
  

  if (msg.action === "DOWNLOAD_PDF") {
    const { url, filename, fileType: requestedType } = msg;
    if (!isValidDownloadUrl(url)) {
    sendResponse({ ok: false, error: "Invalid or unsupported download URL." });
    return false;
  }
  const fileType =
  getFileType(url) ||
  (["pdf", "ppt"].includes(requestedType) ? requestedType : null);

if (!fileType) {
  sendResponse({
  ok: false,
  error: "Unauthorized message sender."
});
  return false;
}

    chrome.downloads.download(
      {
      url,
      filename: safeDownloadName(filename, fileType),      saveAs: false,
      conflictAction: "uniquify"
    },
      downloadId => {
        const error = chrome.runtime.lastError;
        sendResponse(error
          ? { ok: false, error: error.message }
          : { ok: true, downloadId });
      }
    );
    return true;
  }

  if (msg.action === "DOWNLOAD_ALL") {
    const docs = Array.isArray(msg.pdfs) ? msg.pdfs : [];
    if (docs.length > MAX_DOCS_PER_TAB) {
  sendResponse({
    ok: false,
    error: `Maximum ${MAX_DOCS_PER_TAB} documents allowed.`
  });
  return false;
}

    if (!docs.length) {
      sendResponse({ ok: true, count: 0, failed: 0 });
      return false;
    }

    let completed = 0;
    let failed = 0;

    docs.forEach(doc => {
    const fileType = doc && (
  getFileType(doc.url) ||
  (["pdf", "ppt"].includes(doc.fileType) ? doc.fileType : null)
);

if (!doc || !isValidDownloadUrl(doc.url) || !fileType) {
  failed++;
  completed++;

  if (completed === docs.length) {
    sendResponse({ ok: false, count: completed - failed, failed });
  }
  return;
}

    const label = typeof doc.label === "string" ? doc.label : "document";

    const filename = safeDownloadName(label, fileType);

      chrome.downloads.download(
       {
        url: doc.url,
        filename,
        saveAs: false,
        conflictAction: "uniquify"
      },
        () => {
          if (chrome.runtime.lastError) failed++;
          completed++;
         if (completed === docs.length) {
          sendResponse({
            ok: failed === 0,
            count: completed - failed,
            failed
          });
        }
      }
    );
  });
  
    return true;
  }

  // Handle unknown message actions
  sendResponse({
    ok: false,
    error: "Unsupported action."
  });
  return false;
});
