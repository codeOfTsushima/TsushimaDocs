// content.js — DOM and resource scanner for PDF/PPT documents
(() => {
  if (window.__uniPdfDownloaderInjected) return;
  window.__uniPdfDownloaderInjected = true;

  const found = new Map();
  const seenResources = new Set();
  let currentPage = location.href;
  
  const attributes = [
  "data-src", "data-href", "data-url", "data-file",
  "data-pdf", "data-pdf-url", "data-document",
  "data-download", "data-presentation"
];

  function normalize(value) {
  try {
    const url = new URL(value, document.baseURI || location.href);

    if (!["http:", "https:"].includes(url.protocol)) {
      return null;
    }

    return url.href;
  } catch {
    return null;
  }
}

  function getFileType(value) {
    if (!value) return null;
    const url = normalize(value) || value;
    const lower = url.toLowerCase();

    if (
      /\.pdf(?:[?#]|$)/i.test(lower) ||
      /(?:filetype|type|format)=pdf/i.test(lower) ||
      /[?&](?:file|url|src|path)=[^&]*\.pdf/i.test(lower)
    ) return "pdf";

    if (
      /\.(?:pptx?|ppsx?|potx?|odp)(?:[?#]|$)/i.test(lower) ||
      /(?:filetype|type|format)=pptx?/i.test(lower)
    ) return "ppt";

    return null;
  }

  function labelFrom(element) {
    return (
      element?.getAttribute?.("download") ||
      element?.getAttribute?.("title") ||
      element?.getAttribute?.("aria-label") ||
      element?.textContent?.trim()?.slice(0, 100) ||
      null
    );
  }

  function add(value, label, source, forcedType) {
    const url = normalize(value);
    if (!url) return;

    const fileType = forcedType || getFileType(url);
    if (!fileType) return;

    if (!found.has(url)) {
      found.set(url, {
        url,
        label: label || (fileType === "ppt" ? "PowerPoint document" : "PDF document"),
        source,
        fileType
      });
    }
  }


function processElement(element) {
  // Links
  if (element.matches("a[href]")) {
    const href = element.getAttribute("href");
    const type = getFileType(href);

    if (type) add(href, labelFrom(element), "link", type);
  }

  // Embedded documents
  if (element.matches("embed[src], object[data], iframe[src]")) {
    const value =
      element.getAttribute("src") ||
      element.getAttribute("data");

    const mime = (element.getAttribute("type") || "").toLowerCase();

    const type = mime.includes("pdf")
      ? "pdf"
      : (mime.includes("presentation") || mime.includes("powerpoint"))
        ? "ppt"
        : getFileType(value);

    if (type) {
      add(value, labelFrom(element), element.tagName.toLowerCase(), type);
    }

    // Viewer URLs
    const viewerUrl = normalize(value);

    if (viewerUrl) {
      try {
        const parsed = new URL(viewerUrl);
        const inner = ["url", "src", "file", "path"].reduce(
  (result, key) => result || parsed.searchParams.get(key),
  null
);

        const innerType = getFileType(inner);

        if (innerType) {
          add(inner, "Document in viewer", "viewer", innerType);
        }
      } catch {}
    }
  }

  // University-specific data attributes
  for (const attribute of attributes) {
    const value = element.getAttribute(attribute);
    const type = getFileType(value);

    if (type) {
      add(value, labelFrom(element), "data-attribute", type);
    }
  }
}
// Clear previously detected documents when the page URL changes.
function handleNavigation() {
  if (location.href === currentPage) return false;

  currentPage = location.href;

  found.clear();
  seenResources.clear();

  return true;
}

// Detect History API navigation.
function monitorHistoryNavigation(method) {
  const original = history[method];

  history[method] = function (...args) {
    const result = original.apply(this, args);

    if (handleNavigation()) {
      scan();
    }

    return result;
  };
}

monitorHistoryNavigation("pushState");
monitorHistoryNavigation("replaceState");
window.addEventListener("popstate", () => {
  if (handleNavigation()) scan();
});

window.addEventListener("hashchange", () => {
  if (handleNavigation()) scan();
});

// Detect browser back/forward and hash navigation.
window.addEventListener("popstate", () => {
  if (handleNavigation()) scan();
});

window.addEventListener("hashchange", () => {
  if (handleNavigation()) scan();
});

function scan() {
  handleNavigation();
  const selector = [
    "a[href]",
    "embed[src]",
    "object[data]",
    "iframe[src]",
    ...attributes.map(attribute => `[${attribute}]`)
  ].join(",");

  document.querySelectorAll(selector).forEach(processElement);

  // Resource Timing — process each resource URL only once.
try {
  performance.getEntriesByType("resource").forEach(entry => {
    if (seenResources.has(entry.name)) return;

    seenResources.add(entry.name);

    const type = getFileType(entry.name);
    if (type) add(entry.name, null, "network", type);
  });
} catch {}

  // PDF.js
  try {
    const app = window.PDFViewerApplication;
    const pdfUrl = app?.url || app?.pdfDocument?.url;

    if (pdfUrl && pdfUrl !== "about:blank") {
      add(pdfUrl, document.title || "PDF document", "pdfjs", "pdf");
    }
  } catch {}

  return [...found.values()];
}

  // Re-scan when a portal inserts document links asynchronously.
// Process only newly added or modified elements.
function processNode(node) {
  if (node.nodeType !== 1) return;

  processElement(node);

  const selector = [
    "a[href]",
    "embed[src]",
    "object[data]",
    "iframe[src]",
    ...attributes.map(attribute => `[${attribute}]`)
  ].join(",");

  node.querySelectorAll(selector).forEach(processElement);
}

let observerTimer;
const pendingNodes = new Set();

const observer = new MutationObserver(mutations => {
  mutations.forEach(mutation => {
    if (mutation.type === "attributes") {
      pendingNodes.add(mutation.target);
    }

    if (mutation.type === "childList") {
      mutation.addedNodes.forEach(node => {
        if (node.nodeType === 1) {
          pendingNodes.add(node);
        }
      });
    }
  });

  clearTimeout(observerTimer);

  observerTimer = setTimeout(() => {
    pendingNodes.forEach(processNode);
    pendingNodes.clear();
  }, 150);
});

observer.observe(document.documentElement, {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: [
    "href",
    "src",
    "data",
    ...attributes
  ]
});

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || typeof message !== "object" || Array.isArray(message)) {
    return false;
  }
  if (message.action === "PAGE_NAVIGATED") {
    handleNavigation();
    sendResponse({ ok: true });
    return;
  }

  if (message.action === "SCAN_PDFS") {
    sendResponse({ pdfs: scan() });
    return;
  }
});
})();
