import { copyFileSync, mkdirSync } from 'node:fs';

// The build step of the Vercel deployment: the console page is static, so its three files are copied next to the font in public/, which Vercel
// serves from the root. The routes under api/ are built by Vercel itself. The copies are not committed.
const from = new URL('../examples/console/', import.meta.url);
const to = new URL('../public/', import.meta.url);
mkdirSync(to, { recursive: true });
for (const file of ['index.html', 'console.css', 'console.js']) copyFileSync(new URL(file, from), new URL(file, to));
console.log('Console files copied to public/');
