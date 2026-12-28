// The README badge row, all from shields.io: flat-square, the ink label of sent.dm (#130f0c) and the Sent blue value (#266df0).
const STYLE = 'style=flat-square&labelColor=130f0c';
const BLUE = '266df0';

// shields.io path segments: a dash is "--", an underscore is "__", a space is "_".
const seg = (s) => encodeURIComponent(s.replace(/-/g, '--').replace(/_/g, '__').replace(/ /g, '_'));
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** The badge image URL for a static badge: label and value. */
export function staticBadge({ label, value }) {
  return `https://img.shields.io/badge/${seg(label)}-${seg(value)}-${BLUE}?${STYLE}`;
}

/** The workflow status badge. The value colour is forced to the same blue as the others. */
export function workflowBadge({ repo, workflow, label = 'CI' }) {
  return `https://img.shields.io/github/actions/workflow/status/${repo}/${workflow}?${STYLE}&color=${BLUE}&label=${encodeURIComponent(label)}`;
}

/** One <img>, wrapped in a link for the workflow badge. */
export function badgeHtml(badge, repo) {
  if (badge.workflow) {
    const img = `<img alt="${esc(badge.alt)}" src="${workflowBadge({ repo, workflow: badge.workflow, label: badge.label })}">`;
    return `<a href="https://github.com/${repo}/actions/workflows/${badge.workflow}">${img}</a>`;
  }
  return `<img alt="${esc(badge.alt)}" src="${staticBadge(badge)}">`;
}
