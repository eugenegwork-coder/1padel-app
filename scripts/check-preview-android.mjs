import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
const dir = join(process.argv[2], '_expo/static/js/android');
const files = readdirSync(dir).filter(n => n.endsWith('.js'));
if (!files.length) throw Error('No Android JavaScript bundle');
const text = files.map(n => readFileSync(join(dir,n),'utf8')).join('\n');
if (process.argv[3] === 'normal') {
  if (text.includes('preview.invalid') || !/devicePreview:(!1|false),apiBaseUrl:"https:\/\/1-padel\.com"/.test(text)) throw Error('Normal Android bundle contains stale preview configuration');
  console.log('Normal Android runtime configuration verified');
} else {
  if (!/devicePreview:(!0|true),apiBaseUrl:"https:\/\/preview\.invalid"/.test(text)) throw Error('Android preview bundle does not contain isolated runtime configuration');
  console.log('Android isolated runtime configuration verified');
}
