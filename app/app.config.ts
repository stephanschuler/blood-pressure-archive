import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ConfigContext, ExpoConfig } from 'expo/config';
import { withAndroidManifest, withDangerousMod, type ConfigPlugin } from 'expo/config-plugins';

// fotos.db (src/db.ts) aus dem Google-Backup nehmen: Über 25 MB je App sichert Android gar nichts mehr,
// auch die Messwerte nicht. Die Übertragung von Gerät zu Gerät nimmt sie weiter mit.
const FOTOS = ['', '-journal', '-wal', '-shm'].map((suffix) => `<exclude domain="file" path="SQLite/fotos.db${suffix}"/>`).join('');

const ohneFotosImBackup: ConfigPlugin = (config) =>
  withAndroidManifest(
    withDangerousMod(config, ['android', (modConfig) => {
      const xmlDirectory = join(modConfig.modRequest.platformProjectRoot, 'app/src/main/res/xml');
      mkdirSync(xmlDirectory, { recursive: true });
      writeFileSync(join(xmlDirectory, 'backup_bis_android11.xml'), `<full-backup-content>${FOTOS}</full-backup-content>`);
      writeFileSync(join(xmlDirectory, 'backup_ab_android12.xml'), `<data-extraction-rules><cloud-backup>${FOTOS}</cloud-backup></data-extraction-rules>`);
      return modConfig;
    }]),
    (modConfig) => {
      Object.assign(modConfig.modResults.manifest.application![0].$, {
        'android:fullBackupContent': '@xml/backup_bis_android11',
        'android:dataExtractionRules': '@xml/backup_ab_android12',
      });
      return modConfig;
    },
  );

// Android meldet sich als „Version-Commit", etwa 0.0.1-81551eb. GIT_HASH setzt das Makefile:
// gebaut wird in einem Docker-Volume ohne .git.
export default ({ config }: ConfigContext): ExpoConfig =>
  ohneFotosImBackup({
    ...config,
    android: { ...config.android, version: process.env.GIT_HASH ? `${config.version}-${process.env.GIT_HASH}` : config.version },
  } as ExpoConfig);
