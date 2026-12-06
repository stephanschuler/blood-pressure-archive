import { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { useEvent } from 'expo';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, Animated, Appearance, BackHandler, Easing, Image, Keyboard, Modal, Pressable, ScrollView, Text, TextInput, View, useColorScheme } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';

import Lernmodus from './modules/lernmodus';

import { parseAuswahl, type Auswahl } from './src/auswertung';
import { deleteMesspunkt, einspielen, getSetting, insertMesspunkt, listMessungen, migrate, setSetting, sichern, updateMesspunkt, useFotosUndNetze, zaehlen, zaehlenFotos, zaehlenNeueFotos, type Messung } from './src/db';
import { bericht } from './src/bericht';
import { dateiOeffnen, dateiname, inOrdnerSpeichern, pdf, teilen } from './src/datensicherung';
import type { Values } from './src/erkennung/segments';
import { exportiert as exportWert, parseFormat, parseZiel, type Format, type Ziel } from './src/export';
import { importPhotos, pendingPhotos, takePhoto } from './src/foto';
import { archivstandAusblenden, useArchivstand, verbinden } from './src/lernmodus';
import { regelVerletzt, zaehlungText } from './src/netze';
import { uebernehmen, useNetze, useVorschlag, vorschlagen } from './src/netzwahl';
import { parseRaster, type Raster } from './src/raster';
import type { Messpunkt } from './src/messung';
import { erkennungsfehler, useQueue, type Bilanz, type Meldung, type Offen } from './src/queue';
import { Abzeichen, Seitenleiste, type Eintrag } from './src/seitenleiste';
import { Kopf, Startseite } from './src/startseite';
import { csv, xlsx } from './src/tabelle';
import { AKZENT_FARBEN, COLORS, parseAkzent, parseTheme, type Akzent, type Colors, type Theme } from './src/theme';

migrate();
verbinden();

Appearance.setColorScheme(parseTheme(getSetting('theme')));

const SICHERUNG_FAELLIG_MS = 14 * 864e5;

export default function App() {
  return (
    <SafeAreaProvider>
      <Main />
      {/* neben Main: Ein Wechsel zwischen dessen Ansichten verlöre sonst den Code */}
      <Kopplung />
      <Netzvorschlag />
      <Archivfortschritt />
    </SafeAreaProvider>
  );
}

function Main() {
  const schema = useColorScheme() === 'dark' ? 'dark' : 'light';
  const [akzent, setAkzent] = useState(() => parseAkzent(getSetting('akzent')));
  const colors = useMemo(() => ({ ...COLORS[schema], ...AKZENT_FARBEN[akzent][schema] }), [schema, akzent]);
  const insets = useSafeAreaInsets();
  const [messungen, setMessungen] = useState<Messung[]>(listMessungen);
  const [theme, setTheme] = useState<Theme>(() => parseTheme(getSetting('theme')));
  const [auswahl, setAuswahl] = useState(() => parseAuswahl(getSetting('tageshaelfte')));
  const [raster, setRaster] = useState(() => parseRaster(getSetting('raster')));
  const [menue, setMenue] = useState(false);
  const [gesichert, setGesichert] = useState(() => getSetting('gesichert'));
  const [format, setFormat] = useState(() => parseFormat(getSetting('exportformat')));
  const [ziel, setZiel] = useState(() => parseZiel(getSetting('exportziel')));
  const [exportiert, setExportiert] = useState(() => getSetting('exportiert'));
  // 'neu': Eingabe von Hand, ohne Foto
  const [bearbeiten, setBearbeiten] = useState<Messpunkt | 'neu' | null>(null);
  const { offen, nr, gesamt, bereit, next, enqueue, meldung, quittieren } = useQueue(() => setMessungen(listMessungen()));
  useFotosUndNetze();

  useEffect(() => {
    pendingPhotos().then((fotos) => fotos.length && enqueue(fotos));
  }, []);

  // Android-Zurück-Taste schließt die Ansicht, statt die App zu beenden; bei einer Aufnahme erst nach
  // Rückfrage, das Foto wird danach gelöscht
  useEffect(() => {
    if (!offen && !bearbeiten) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (bearbeiten) setBearbeiten(null);
      else if (offen!.foto.temporaer) {
        Alert.alert('Aufnahme verwerfen?', 'Das Foto wird gelöscht, die Werte werden nicht gespeichert.', [
          { text: 'Abbrechen', style: 'cancel' },
          { text: 'Verwerfen', style: 'destructive', onPress: () => next('verworfen') },
        ]);
      } else next('verworfen');
      return true;
    });
    return () => sub.remove();
  }, [offen, bearbeiten]);

  const waehleTheme = (t: Theme) => {
    setSetting('theme', t);
    Appearance.setColorScheme(t);
    setTheme(t);
  };
  const waehleRaster = (r: Raster) => {
    setSetting('raster', r);
    setRaster(r);
  };
  const waehleAkzent = (a: Akzent) => {
    setSetting('akzent', a);
    setAkzent(a);
  };
  const waehleFormat = (f: Format) => {
    setSetting('exportformat', f);
    setFormat(f);
  };
  const waehleZiel = (z: Ziel) => {
    setSetting('exportziel', z);
    setZiel(z);
  };
  const waehleAuswahl = (a: Auswahl) => {
    setSetting('tageshaelfte', a);
    setAuswahl(a);
  };

  const askDelete = (p: Messpunkt) =>
    Alert.alert('Messpunkt löschen?', `${p.sys}/${p.dia}, Puls ${p.puls}\n${new Date(p.zeit).toLocaleString('de-DE')}`, [
      { text: 'Abbrechen', style: 'cancel' },
      { text: 'Löschen', style: 'destructive', onPress: () => { deleteMesspunkt(p.id); setBearbeiten(null); setMessungen(listMessungen()); } },
    ]);

  // jeder Fehler sichtbar: sonst verlässt sich der Nutzer auf eine Sicherung, die es nicht gibt
  const versuchen = (titel: string, aktion: () => Promise<unknown>) => () => aktion().catch((e) => Alert.alert(titel, String(e)));
  const punkte = () => messungen.flatMap((m) => m.punkte);
  const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const sicherungSpeichern = versuchen('Nicht gesichert', async () => {
    if (!(await inOrdnerSpeichern(dateiname('sqlite'), 'application/octet-stream', sichern()))) return;
    const jetzt = new Date().toISOString();
    setSetting('gesichert', jetzt);
    setGesichert(jetzt);
    Alert.alert('Gesichert', `${zaehlen()} Messpunkte.`);
  });
  const gesichertAm = gesichert && new Date(gesichert).toLocaleDateString('de-DE');
  const sicherungFaellig = messungen.length > 0 && (!gesichert || Date.now() - Date.parse(gesichert) > SICHERUNG_FAELLIG_MS);
  const sicherung: Eintrag[] = [
    { label: 'Speichern', icon: require('./assets/download.png'), detail: gesichertAm ? `Zuletzt am ${gesichertAm}` : 'Noch nie gesichert', onPress: sicherungSpeichern },
    {
      label: 'Einspielen', icon: require('./assets/upload-file.png'),
      onPress: versuchen('Nicht eingespielt', async () => {
        const bytes = await dateiOeffnen();
        if (!bytes) return;
        let r: ReturnType<typeof einspielen>;
        try {
          r = einspielen(bytes);
        } catch {
          return Alert.alert('Nicht eingespielt', 'Keine Datensicherung dieser App.');
        }
        if (r === 'zu neu') return Alert.alert('Nicht eingespielt', 'Die Sicherung stammt von einer neueren App-Version.');
        setMessungen(listMessungen());
        Alert.alert('Eingespielt', `${r.gelesen} Messpunkte gelesen, ${r.neu} neu übernommen.`);
      }),
    },
  ];
  const exportieren = versuchen(ziel === 'teilen' ? 'Nicht geteilt' : 'Nicht gespeichert', async () => {
    const [mime, inhalt]: [string, string | Uint8Array] = format === 'csv' ? ['text/csv', csv(punkte())]
      : format === 'xlsx' ? [XLSX, xlsx(punkte())]
        : ['application/pdf', await pdf(bericht(punkte(), AKZENT_FARBEN[akzent].light))];
    if (ziel === 'teilen') await teilen(dateiname(format), mime, inhalt);
    else if (await inOrdnerSpeichern(dateiname(format), mime, inhalt)) Alert.alert('Gespeichert', `${zaehlen()} Messpunkte.`);
    else return;
    const wert = exportWert(format, ziel);
    setSetting('exportiert', wert);
    setExportiert(wert);
  });

  const screen = { flex: 1, backgroundColor: colors.bg, paddingTop: insets.top + 8, paddingBottom: insets.bottom + 8, paddingHorizontal: 16 };

  if (offen) {
    return (
      <View style={screen}>
        {offen.reading ? (
          <Bestaetigung key={offen.foto.uri} offen={offen} nr={nr} gesamt={gesamt} bereit={bereit} onDone={next} colors={colors} />
        ) : (
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
            <Loader />
            <Text style={{ color: colors.sub, marginTop: 12 }}>Erkenne …</Text>
          </View>
        )}
        <StatusBar style="auto" />
      </View>
    );
  }

  if (bearbeiten) {
    const punkt = bearbeiten === 'neu' ? undefined : bearbeiten;
    return (
      <View style={screen}>
        <Bearbeiten
          key={punkt?.id ?? 'neu'}
          punkt={punkt}
          onSave={(p) => { if (punkt) updateMesspunkt(punkt.id, p); else insertMesspunkt(p); setBearbeiten(null); setMessungen(listMessungen()); }}
          onCancel={() => setBearbeiten(null)}
          onDelete={punkt && (() => askDelete(punkt))}
          colors={colors}
        />
        <StatusBar style="auto" />
      </View>
    );
  }

  const neu = zaehlenNeueFotos();
  return (
    <View style={screen}>
      <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 8 }}>
        <Pressable onPress={() => setMenue(true)} accessibilityRole="button" accessibilityLabel="Menü" accessibilityHint={neu ? `${neu} neue Fotos zum Lernen` : undefined} style={{ width: 44, height: 44, marginLeft: -10, alignItems: 'center', justifyContent: 'center' }}>
          <Image source={require('./assets/menu.png')} style={{ width: 24, height: 24, tintColor: colors.text }} />
          <Abzeichen zahl={neu} colors={colors} lage={{ top: 4, right: 4 }} />
        </Pressable>
        <Kopf messungen={messungen} auswahl={auswahl} onAuswahl={waehleAuswahl} colors={colors} />
      </View>
      {sicherungFaellig && (
        <Pressable onPress={sicherungSpeichern} accessibilityRole="button" style={{ backgroundColor: colors.uncertain, borderRadius: 8, paddingVertical: 6, paddingHorizontal: 10, marginBottom: 6 }}>
          <Text style={{ fontSize: 13, color: colors.text }}>
            {gesichertAm ? `Letzte Datensicherung am ${gesichertAm}` : 'Noch keine Datensicherung'} · <Text style={{ fontWeight: '700' }}>Jetzt sichern</Text>
          </Text>
        </Pressable>
      )}
      <Startseite messungen={messungen} auswahl={auswahl} raster={raster} colors={colors} onEdit={setBearbeiten} onDelete={askDelete} />
      <View style={{ flexDirection: 'row', gap: 8, paddingTop: 8 }}>
        {/* Aufnehmen rechts: häufiger gebraucht, für den rechten Daumen */}
        <IconButton label="Von Hand eintragen" icon={require('./assets/edit.png')} onPress={() => setBearbeiten('neu')} />
        <IconButton label="Fotos importieren" icon={require('./assets/add-photo-alternate.png')} onPress={async () => enqueue(await importPhotos())} />
        <IconButton label="Foto aufnehmen" icon={require('./assets/add-a-photo.png')} onPress={async () => enqueue(await takePhoto())} />
      </View>
      {meldung && <Importmeldung meldung={meldung} onClose={quittieren} unten={insets.bottom + 84} colors={colors} />}
      <Seitenleiste offen={menue} onClose={() => setMenue(false)} theme={theme} onTheme={waehleTheme} raster={raster} onRaster={waehleRaster} akzent={akzent} onAkzent={waehleAkzent} sicherung={sicherung} format={format} onFormat={waehleFormat} ziel={ziel} onZiel={waehleZiel} onExport={exportieren} exportiert={exportiert} fotos={menue ? zaehlenFotos() : 0} neu={neu} fehler={erkennungsfehler()} colors={colors} />
      <StatusBar style="auto" />
    </View>
  );
}

/** Der Chrome am Mac zeigt denselben Code; Kotlin schließt mit `code: null`, auch nach 60 s. */
function Kopplung() {
  const colors = COLORS[useColorScheme() === 'dark' ? 'dark' : 'light'];
  const { code } = useEvent(Lernmodus, 'onKopplung', { code: null });
  if (!code) return null;
  const knopf = (label: string, bestaetigt: boolean) => (
    <Pressable onPress={() => Lernmodus.koppeln(code, bestaetigt)} accessibilityRole="button" style={{ paddingVertical: 10, paddingHorizontal: 16 }}>
      <Text style={{ fontSize: 14, fontWeight: '600', color: colors.focus }}>{label}</Text>
    </Pressable>
  );
  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={() => Lernmodus.koppeln(code, false)}>
      <View style={{ flex: 1, backgroundColor: '#0008', justifyContent: 'center', padding: 24 }}>
        <View style={{ backgroundColor: colors.bg, borderRadius: 28, padding: 24, gap: 16, elevation: 6 }}>
          <Text style={{ fontSize: 24, color: colors.text }}>Bist das du?</Text>
          <Text style={{ fontSize: 14, color: colors.sub }}>Ein Browser will sich mit dem Lern-Modus verbinden. Ja nur, wenn der Chrome am Mac diesen Code zeigt:</Text>
          <Text style={{ fontSize: 36, fontFamily: 'monospace', letterSpacing: 4, textAlign: 'center', color: colors.text }}>{code}</Text>
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
            {knopf('Nein', false)}
            {knopf('Ja', true)}
          </View>
        </View>
      </View>
    </Modal>
  );
}

/** Die Trainingsseite misst, das Handy prüft nur die Regel; übernommen wird erst auf Tipp. */
function Netzvorschlag() {
  const colors = COLORS[useColorScheme() === 'dark' ? 'dark' : 'light'];
  const vorschlag = useVorschlag();
  const netze = useNetze('leser');
  if (!vorschlag) return null;
  const { fotos, klassisch, aktiv, neu, test } = vorschlag.kennzahlen;
  // Gegen das jetzt aktive: Es kann sich seit dem Senden auf der Seite „Lernen“ geändert haben.
  const grund = regelVerletzt(vorschlag.kennzahlen, netze.find((netz) => netz.aktiv)?.id ?? null);
  const zeile = (label: string, zaehlung: typeof neu) => (
    <View key={label}>
      <Text style={{ fontSize: 14, fontWeight: '600', color: colors.text }}>{label}</Text>
      <Text style={{ fontSize: 14, color: colors.sub }}>{zaehlungText(zaehlung, fotos)}</Text>
    </View>
  );
  const knopf = (label: string, onPress: () => void) => (
    <Pressable onPress={onPress} accessibilityRole="button" style={{ paddingVertical: 10, paddingHorizontal: 16 }}>
      <Text style={{ fontSize: 14, fontWeight: '600', color: colors.focus }}>{label}</Text>
    </Pressable>
  );
  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={() => vorschlagen(null)}>
      <View style={{ flex: 1, backgroundColor: '#0008', justifyContent: 'center', padding: 24 }}>
        <View style={{ backgroundColor: colors.bg, borderRadius: 28, padding: 24, gap: 12, elevation: 6 }}>
          <Text style={{ fontSize: 24, color: colors.text }}>Netz empfangen</Text>
          <Text style={{ fontSize: 14, color: colors.sub }}>
            {`Trainiert am ${zeitpunkt(new Date(vorschlag.zeit))}, geprüft an ${fotos} zurückgehaltenen Fotos.${test ? ' Testnetz: Kennzahlen erfunden.' : ''}`}
          </Text>
          {zeile('Klassisch', klassisch)}
          {aktiv && zeile('Bisher aktives Netz', aktiv)}
          {zeile('Neues Netz', neu)}
          {grund && <Text style={{ fontSize: 14, fontWeight: '600', color: colors.up }}>{`Schlechter als bisher: ${grund}`}</Text>}
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
            {knopf('Verwerfen', () => vorschlagen(null))}
            {knopf('Übernehmen', () => uebernehmen(vorschlag))}
          </View>
        </View>
      </View>
    </Modal>
  );
}

// Kein Modal: Der Upload läuft Minuten, die App bleibt währenddessen bedienbar.
function Archivfortschritt() {
  const colors = COLORS[useColorScheme() === 'dark' ? 'dark' : 'light'];
  const insets = useSafeAreaInsets();
  const stand = useArchivstand();
  if (!stand) return null;
  const fertig = stand.nr === stand.gesamt;
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        position: 'absolute', left: 12, right: 12, top: insets.top + 60, minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10,
        paddingVertical: 6, paddingLeft: 16, paddingRight: 8, borderRadius: 4, backgroundColor: colors.tooltip, elevation: 6,
      }}
    >
      <Text style={{ flex: 1, color: colors.tooltipText, fontSize: 14 }}>
        {`${fertig ? 'Archivfotos übernommen' : 'Archivfotos kommen an'}: ${stand.nr} von ${stand.gesamt}`}
      </Text>
      <Pressable onPress={archivstandAusblenden} accessibilityRole="button" style={{ padding: 8 }}>
        <Text style={{ color: colors.tooltipAction, fontSize: 14, fontWeight: '600' }}>{fertig ? 'OK' : 'Ausblenden'}</Text>
      </Pressable>
    </View>
  );
}

type Werte = Pick<Messpunkt, 'sys' | 'dia' | 'puls'>;

const zeitpunkt = (d: Date) => d.toLocaleString('de-DE', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Datum, dann Uhrzeit; Abbruch in einem der beiden Dialoge ändert nichts. */
function zeitWaehlen(d: Date, onWahl: (d: Date) => void) {
  DateTimePickerAndroid.open({
    value: d, mode: 'date', maximumDate: new Date(),
    onChange: (e, tag) => {
      if (e.type !== 'set' || !tag) return;
      DateTimePickerAndroid.open({
        value: tag, mode: 'time', is24Hour: true,
        // volle Minute: ein zweiter Import desselben Fotos mit derselben Wahl bleibt ein Doppelter
        onChange: (e, t) => { if (e.type === 'set' && t) onWahl(new Date(new Date(t).setSeconds(0, 0))); },
      });
    },
  });
}

function Zeit({ zeit, onChange, colors }: { zeit: Date; onChange: (d: Date) => void; colors: Colors }) {
  return (
    <Pressable onPress={() => zeitWaehlen(zeit, onChange)} accessibilityRole="button" accessibilityHint="Zeit ändern">
      <Text style={{ color: colors.focus, textDecorationLine: 'underline' }}>{zeitpunkt(zeit)}</Text>
    </Pressable>
  );
}

function Bestaetigung({ offen, nr, gesamt, bereit, onDone, colors }: {
  offen: Offen; nr: number; gesamt: number; bereit: number; onDone: (ausgang: 'uebernommen' | 'verworfen', punkt?: Omit<Messpunkt, 'id'>) => void; colors: Colors;
}) {
  const { foto, reading } = offen;
  const [zeit, setZeit] = useState(foto.zeit);
  return (
    <Werteingabe
      werte={reading!.values}
      unsicher={reading!.uncertain}
      bild={foto.uri}
      links={[{ label: 'Verwerfen', icon: require('./assets/delete.png'), onPress: () => onDone('verworfen') }]}
      onSave={(werte) => {
        const punkt = { zeit: zeit.toISOString(), ...werte };
        insertMesspunkt(punkt);
        onDone('uebernommen', punkt);
      }}
      colors={colors}
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <Text style={{ color: colors.text, fontSize: 16, fontWeight: '700' }}>Foto {nr} von {gesamt}</Text>
        <Zeit zeit={zeit} onChange={setZeit} colors={colors} />
      </View>
      {foto.zeitAngenommen && zeit === foto.zeit && (
        <Text style={{ color: colors.text, backgroundColor: colors.uncertain, fontSize: 13, paddingHorizontal: 6, paddingVertical: 2, marginTop: 4 }}>
          Zeitpunkt nicht im Foto, jetzt angenommen; antippen zum Ändern
        </Text>
      )}
      <View style={{ height: 4, borderRadius: 2, backgroundColor: colors.photo, marginVertical: 8 }}>
        <View testID="erkannt" style={{ position: 'absolute', width: `${(100 * (nr - 1 + bereit)) / gesamt}%`, height: 4, borderRadius: 2, backgroundColor: colors.erkannt }} />
        <View testID="bestaetigt" style={{ position: 'absolute', width: `${(100 * (nr - 1)) / gesamt}%`, height: 4, borderRadius: 2, backgroundColor: '#E53946' }} />
      </View>
    </Werteingabe>
  );
}

/** Ohne punkt: neuer Messpunkt von Hand, Zeit „jetzt" auf die volle Minute. */
function Bearbeiten({ punkt, onSave, onCancel, onDelete, colors }: {
  punkt?: Messpunkt; onSave: (p: Omit<Messpunkt, 'id'>) => void; onCancel: () => void; onDelete?: () => void; colors: Colors;
}) {
  const [zeit, setZeit] = useState(() => (punkt ? new Date(punkt.zeit) : new Date(new Date().setSeconds(0, 0))));
  const abbrechen: Knopf = { label: 'Abbrechen', icon: require('./assets/close.png'), onPress: onCancel };
  return (
    <Werteingabe
      werte={punkt ? [punkt.sys, punkt.dia, punkt.puls] : [null, null, null]}
      unsicher={[false, false, false]}
      links={onDelete ? [{ label: 'Löschen', icon: require('./assets/delete.png'), onPress: onDelete }, abbrechen] : [abbrechen]}
      onSave={(w) => onSave({ zeit: zeit.toISOString(), ...w })}
      colors={colors}
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <Text style={{ color: colors.text, fontSize: 16, fontWeight: '700' }}>{punkt ? 'Messpunkt bearbeiten' : 'Messpunkt eintragen'}</Text>
        <Zeit zeit={zeit} onChange={setZeit} colors={colors} />
      </View>
    </Werteingabe>
  );
}

type Knopf = { label: string; icon: number; onPress: () => void };

function Werteingabe({ werte: anfang, unsicher, bild, links, onSave, colors, children }: {
  werte: Values; unsicher: boolean[]; bild?: string; links: Knopf[]; onSave: (w: Werte) => void; colors: Colors; children: ReactNode;
}) {
  const [werte, setWerte] = useState(anfang.map((v) => (v === null ? '' : String(v))));
  const [fokus, setFokus] = useState<number | null>(null);
  const felder = useRef<(TextInput | null)[]>([]);
  const scroll = useRef<ScrollView>(null);
  const inhalt = useRef<View>(null);
  const [hoehe, setHoehe] = useState(0);
  const [tastatur, setTastatur] = useState(0);
  const tastaturOben = useRef<number | null>(null);
  const zahlen = werte.map((w) => (/^\d{2,3}$/.test(w) ? Number(w) : null));
  const gueltig = zahlen.every((z) => z !== null);
  const markiert = zahlen.map((z, i) => unsicher[i] || z === null);

  const speichern = () => onSave({ sys: zahlen[0]!, dia: zahlen[1]!, puls: zahlen[2]! });

  const weiter = (i: number) => {
    const unten = markiert.findIndex((m, j) => m && j > i);
    if (unten >= 0) felder.current[unten]?.focus();
    else if (gueltig) speichern();
    else felder.current[zahlen.indexOf(null)]?.focus();
  };

  // Android legt die Tastatur über die App, statt sie zu verkleinern: Platz in Tastaturhöhe anhängen
  useEffect(() => {
    const auf = Keyboard.addListener('keyboardDidShow', (e) => {
      tastaturOben.current = e.endCoordinates.screenY;
      setTastatur(e.endCoordinates.height);
    });
    const zu = Keyboard.addListener('keyboardDidHide', () => {
      tastaturOben.current = null;
      setTastatur(0);
    });
    return () => { auf.remove(); zu.remove(); };
  }, []);

  // Unterkante des Felds 8 dp über die Tastatur
  const ausrichten = (i: number) => {
    const oben = tastaturOben.current;
    if (oben === null) return;
    scroll.current?.getNativeScrollRef()?.measureInWindow((_x, top) =>
      felder.current[i]?.measureLayout(inhalt.current!, (_x, y, _w, h) =>
        scroll.current?.scrollTo({ y: Math.max(0, y + h + 8 - (oben - top)) })));
  };

  return (
    <ScrollView
      ref={scroll}
      style={{ flex: 1 }}
      keyboardShouldPersistTaps="handled"
      onLayout={(e) => setHoehe(e.nativeEvent.layout.height)}
      // erst hier ist der angehängte Platz gelegt; ein früheres scrollTo würde auf die alte Höhe gekappt
      onContentSizeChange={() => fokus !== null && ausrichten(fokus)}
    >
      <View ref={inhalt} style={{ height: hoehe }}>
        {children}
        {bild ? <Image source={{ uri: bild }} style={{ width: '100%', flex: 1, backgroundColor: colors.photo }} resizeMode="contain" /> : <View style={{ flex: 1 }} />}
        <View style={{ borderWidth: 2, borderColor: colors.text, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 4, marginTop: 12 }}>
          {['SYS', 'DIA', 'PUL'].map((label, i) => (
            <View key={label} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6, borderTopWidth: i ? 1 : 0, borderColor: colors.line }}>
              <Text style={{ width: 40, color: colors.sub }}>{label}</Text>
              <TextInput
                ref={(r) => { felder.current[i] = r; }}
                accessibilityLabel={label}
                value={werte[i]}
                onChangeText={(t) => setWerte((w) => w.map((x, j) => (j === i ? t : x)))}
                keyboardType="number-pad"
                maxLength={3}
                autoFocus={i === markiert.indexOf(true)}
                returnKeyType="next"
                submitBehavior="submit"
                onSubmitEditing={() => weiter(i)}
                onFocus={() => { setFokus(i); ausrichten(i); }}
                onBlur={() => setFokus(null)}
                style={{
                  flex: 1, fontSize: i < 2 ? 44 : 32, textAlign: 'right', paddingVertical: 2, paddingHorizontal: 8,
                  borderWidth: 2, borderRadius: 8, color: colors.text,
                  backgroundColor: markiert[i] ? colors.uncertain : 'transparent',
                  borderColor: fokus === i ? colors.focus : 'transparent',
                }}
              />
            </View>
          ))}
        </View>
        <View style={{ flexDirection: 'row', gap: 8, paddingTop: 8 }}>
          {links.map((k) => <IconButton key={k.label} {...k} />)}
          <IconButton label="Speichern" icon={require('./assets/check.png')} onPress={speichern} disabled={!gueltig} />
        </View>
      </View>
      <View style={{ height: tastatur }} />
    </ScrollView>
  );
}

function IconButton({ label, icon, onPress, disabled }: { label: string; icon: number; onPress: () => void; disabled?: boolean }) {
  return (
    <View style={{ flex: 1, alignItems: 'center', padding: 8 }}>
      <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: '#E53946', alignItems: 'center', justifyContent: 'center', elevation: 4, opacity: disabled ? 0.4 : 1 }}>
        <Image source={icon} style={{ width: 32, height: 32, tintColor: '#fff' }} />
      </Pressable>
    </View>
  );
}

const BILANZ: [keyof Bilanz, string][] = [['uebernommen', 'übernommen'], ['schonDa', 'schon da'], ['verworfen', 'verworfen']];

/** Snackbar nach Import oder Aufnahme; Zähler ohne Treffer entfallen. */
function Importmeldung({ meldung: { titel, bilanz }, onClose, unten, colors }: { meldung: Meldung; onClose: () => void; unten: number; colors: Colors }) {
  const t = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(t, { toValue: 1, duration: 250, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
    const zu = setTimeout(onClose, 8000);
    return () => clearTimeout(zu);
  }, []);
  return (
    <Animated.View
      accessibilityLiveRegion="polite"
      style={{
        position: 'absolute', left: 12, right: 12, bottom: unten, minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10,
        paddingVertical: 6, paddingLeft: 16, paddingRight: 8, borderRadius: 4, backgroundColor: colors.tooltip, elevation: 6,
        opacity: t, transform: [{ translateY: t.interpolate({ inputRange: [0, 1], outputRange: [24, 0] }) }],
      }}
    >
      <View style={{ flex: 1 }}>
        <Text style={{ color: colors.tooltipText, fontSize: 14 }}>{titel}</Text>
        <View style={{ flexDirection: 'row', gap: 4, marginTop: 2 }}>
          {BILANZ.filter(([k]) => bilanz[k]).map(([k, label]) => (
            <View key={k} style={{ borderRadius: 8, paddingHorizontal: 6, paddingVertical: 1, backgroundColor: `${colors.tooltipText}24` }}>
              <Text style={{ color: colors.tooltipText, fontSize: 11, lineHeight: 16 }}>{bilanz[k]} {label}</Text>
            </View>
          ))}
        </View>
      </View>
      <Pressable onPress={onClose} accessibilityRole="button" style={{ padding: 8 }}>
        <Text style={{ color: colors.tooltipAction, fontSize: 14, fontWeight: '600' }}>OK</Text>
      </Pressable>
    </Animated.View>
  );
}

// Maße aus assets/svg/loader-*.svg: 512er Raster auf 128 dp, Schlagabstand 230.
function Loader() {
  const t = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const a = Animated.loop(Animated.timing(t, { toValue: 1, duration: 1000, easing: Easing.linear, useNativeDriver: true }));
    a.start();
    return () => a.stop();
  }, [t]);
  const layer = { position: 'absolute', width: 128, height: 128 } as const;
  return (
    <View style={{ width: 128, height: 128, borderRadius: 28, overflow: 'hidden', backgroundColor: '#263238' }}>
      <Image source={require('./assets/loader-herz.png')} style={layer} />
      <Animated.Image
        source={require('./assets/loader-puls.png')}
        style={[layer, { width: 192, transform: [{ translateX: t.interpolate({ inputRange: [0, 1], outputRange: [0, -57.5] }) }] }]}
      />
      <Image source={require('./assets/loader-viewfinder.png')} style={layer} />
      <Animated.View
        style={{
          position: 'absolute', left: 35.5, top: 35.5, width: 5, height: 5, borderRadius: 2.5, backgroundColor: '#E53946',
          opacity: t.interpolate({ inputRange: [0, 0.6, 0.61, 1], outputRange: [1, 1, 0.15, 0.15] }),
        }}
      />
    </View>
  );
}
