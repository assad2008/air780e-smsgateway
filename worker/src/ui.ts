import { html, css, js } from "./ui.generated";

const favicon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#2f7cf6"/><stop offset="1" stop-color="#18b6a0"/></linearGradient></defs>
  <rect width="64" height="64" rx="14" fill="#0f172a"/>
  <path d="M18 22h28v20H18z" fill="none" stroke="url(#g)" stroke-width="4" stroke-linejoin="round"/>
  <path d="M18 23l14 11 14-11" fill="none" stroke="url(#g)" stroke-width="4" stroke-linejoin="round"/>
  <circle cx="48" cy="16" r="6" fill="#12b76a"/>
</svg>`;

export function renderHtml(): string {
  return html;
}

export function renderCss(): string {
  return css;
}

export function renderJs(): string {
  return js;
}

export function renderFavicon(): string {
  return favicon;
}
