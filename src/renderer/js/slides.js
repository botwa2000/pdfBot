// The five slides that introduce BoniPDF (js/intro.js shows them).
import { showIntro } from './intro.js';

const A = 'var(--accent)';
const S = 'var(--surface)';
const G = 'var(--line-strong)';
const T = 'var(--tile-bg)';
const svg = (body) => `<svg viewBox="0 0 320 240" aria-hidden="true" fill="none" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const line = (x, y, w, c = G) => `<path d="M${x} ${y}h${w}" stroke="${c}" stroke-width="6"/>`;
const box = (x, y, w, h, turn = 0, inner = '', c = G) => `<g transform="translate(${x} ${y}) rotate(${turn})"><rect width="${w}" height="${h}" rx="8" fill="${S}" stroke="${c}" stroke-width="2"/>${inner}</g>`;
const tick = (x, y) => `<circle cx="${x}" cy="${y}" r="13" fill="${A}"/><path d="M${x - 6} ${y}l4 5 8-9" stroke="#fff" stroke-width="3"/>`;
const privacy = svg(`<rect x="60" y="34" width="200" height="132" rx="12" fill="${S}" stroke="${G}" stroke-width="3"/><path d="M40 190h240l-14 18H54z" fill="${G}"/><path d="M160 54l40 14v28c0 26-18 42-40 48-22-6-40-22-40-48V68z" fill="${A}"/><path d="M143 98l12 13 23-26" stroke="#fff" stroke-width="7"/>
  <g transform="translate(242 6)"><path d="M18 40a13 13 0 0 1 2-26 18 18 0 0 1 34 5 11 11 0 0 1-1 21z" fill="${T}" stroke="${G}" stroke-width="2"/><path d="M12 48L62 4" stroke="var(--danger)" stroke-width="5"/></g>`);
const page = (x, y, w, h, turn = 0, c = G) => box(x, y, w, h, turn, `${line(14, 22, w * 0.45, c)}${line(14, 40, w - 30)}${h > 80 ? line(14, 58, w - 42) : ''}`, c);

const NAME = 'BoniPDF';
const SLIDES = [
  { title: 'Change any PDF', text: 'Click a line of text and type. Add text, pictures, highlights, shapes, comments and links.',
    points: ['BoniPDF matches the font, size and colour', 'Fill in forms and find text', 'Every change can be undone'],
    art: svg(`${box(74, 20, 156, 200, 0, `${line(20, 32, 70, A)}${line(20, 62, 116)}<rect x="14" y="80" width="128" height="28" rx="4" fill="var(--accent-soft)" stroke="${A}" stroke-width="2" stroke-dasharray="5 5"/>${line(22, 94, 74)}<path d="M110 85v18" stroke="${A}" stroke-width="3"/>${line(20, 130, 116)}${line(20, 152, 92)}${line(20, 174, 60)}`)}<g transform="translate(214 78) rotate(45)"><rect width="18" height="70" rx="3" fill="${A}"/><path d="M0 70h18l-9 18z" fill="${G}"/></g>`) },
  { title: 'Put pages in order', text: 'Move, rotate, insert, delete and extract pages, or merge several files into one.',
    points: ['Drag pages where you want them', 'Split a file by pages or ranges', 'Turn pictures into a PDF, or make a PDF smaller'],
    art: svg(`${page(26, 62, 76, 100)}${page(122, 34, 76, 100, 5, A)}${page(218, 62, 76, 100)}<path d="M160 146v34M126 180h68M136 170l-10 10 10 10M184 170l10 10-10 10" stroke="${A}" stroke-width="5"/>`) },
  { title: 'Scans become text', text: 'Text recognition makes scanned pages searchable, selectable and editable, without internet.',
    points: ['English, German, French, Spanish, Italian, Russian and Ukrainian', 'The recognised text is saved in the PDF', 'Save as Word, pictures or plain text'],
    art: svg(`${page(30, 34, 112, 164)}<path d="M18 116h136" stroke="${A}" stroke-width="4" stroke-dasharray="2 9"/><path d="M164 116h26m-9-9l9 9-9 9" stroke="${A}" stroke-width="5"/>${box(204, 70, 92, 92, 0, `<text x="46" y="60" text-anchor="middle" font-size="40" font-weight="700" fill="${A}" stroke="none">Aa</text>`)}${tick(292, 74)}`) },
  { title: 'Sign, protect and remove for good', text: 'Sign documents, set a password, and black out private passages.',
    points: ['Draw or type your signature, or use a picture', 'AES-256 passwords for files you pass on', 'Redacted text is removed from the file, not just covered'],
    art: svg(`${box(36, 24, 140, 186, 0, `${line(18, 30, 64, A)}${line(18, 54, 104)}<rect x="16" y="70" width="80" height="16" rx="2" fill="var(--text)"/>${line(18, 106, 92)}<path d="M20 158c14-26 22-24 18-6s10 8 18-4 10 0 14 6 14-6 26-8" stroke="${A}" stroke-width="4"/><path d="M18 170h104" stroke="${G}" stroke-width="2"/>`)}<g transform="translate(200 76)"><rect y="38" width="88" height="66" rx="12" fill="${A}"/><path d="M20 38V24a24 24 0 0 1 48 0v14" stroke="${A}" stroke-width="9"/><circle cx="44" cy="66" r="8" fill="#fff"/><path d="M44 70v14" stroke="#fff" stroke-width="6"/></g>`) },
  { title: 'Your documents stay with you', text: 'Everything happens on this PC, also the text recognition. BoniPDF works without internet and never uploads anything.',
    points: ['No account, no cloud, no tracking, no advertising', 'Nobody else sees your documents, not even the maker of BoniPDF', 'Unsaved work is brought back after a crash'], art: privacy },
];

const labels = (again) => ({ skip: 'Skip', back: 'Back', next: 'Next', start: again ? 'Close' : 'Get started', hide: 'Don’t show this again', language: 'Language' });

/** `again` is true when opened from Settings. */
export async function introduce(settings, save, again = false) {
  if (settings.introHidden && !again) return;
  const r = await showIntro({ slides: SLIDES, name: NAME, labels: labels(again), hidden: !!settings.introHidden });
  if (r.hidden !== !!settings.introHidden) await save({ introHidden: r.hidden });
}
