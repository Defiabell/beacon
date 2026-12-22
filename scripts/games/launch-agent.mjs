// Emit a per-user launchd definition. No credentials or installation side effects.
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {dirname} from 'node:path';
const xml = str=>str.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const dir=xml(homedir()+'/.local/share/defiabell/beacon-games');
const node=xml(process.execPath);
const script=xml(fileURLToPath(new URL('./sync.mjs',import.meta.url)));
console.log(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.defiabell.beacon-games</string>
  <key>ProgramArguments</key><array>
    <string>${node}</string>
    <string>--env-file=${dir}/sync.env</string>
    <string>${script}</string><string>--send</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>${xml(homedir())}/.local/bin:${xml(dirname(process.execPath))}:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>11</integer><key>Minute</key><integer>20</integer></dict>
  <key>StandardOutPath</key><string>${dir}/sync.log</string>
  <key>StandardErrorPath</key><string>${dir}/sync.log</string>
</dict></plist>`);
