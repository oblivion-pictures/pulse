import AVFoundation
import CallKit
import LiveKit

/// Die Session-Seite des Systemanrufs: Ende, Rückgabe und Ausgabe — aus
/// `SpracheSystemanruf.swift` herausgelöst, damit beide unter der
/// Grössen-Policy bleiben (`PLAN.md` §12.1).
///
/// **`private` gilt in Swift je DATEI.** Deshalb sind die Glieder, die beide
/// Dateien brauchen, hier und dort intern statt privat. Die Begründungen
/// stehen an den Stellen selbst; der Kopf von `SpracheSystemanruf.swift`
/// sagt, warum es den Systemanruf überhaupt gibt.
///
/// **Kategorie und Maschine stellt die Anruf-Verwaltung**, wie beim
/// 1:1-Anruf (`AnrufSitzung.swift::kategorieSetzen`, `maschineStellen`):
/// eine Fassung für beide Wege statt einer zweiten Abschrift.
extension SpracheSystemanruf {
    // MARK: - Enden

    /// Der Systemanruf wird bei CallKit beendet; die Session kommt mit
    /// `didDeactivate` zurück (`fortsetzen`). Aus `raumLoesen`, wenn der Raum
    /// sich auflöst — und über `weichen` in allen anderen Fällen.
    func beenden(grund: String) {
        aufHauptthread { [self] in
            guard fuehrt else { return }
            if let u = uuid {
                Anrufverwaltung.geteilt.anbieter?.reportCall(with: u, endedAt: nil, reason: .remoteEnded)
            }
            fortsetzen(grund: grund)
        }
    }

    /// Der Systemanruf endet, der KANAL läuft weiter. Rufer: ein 1:1-Anruf
    /// wird gemeldet oder begonnen (`AnrufPush.swift`, `AnrufCallKit.swift`),
    /// der Schalter ging aus, oder ein neuer Beitritt kommt
    /// (`SpracheSystemanruf.swift`). Für die 1:1-Rufer muss es im selben
    /// Lauf geschehen wie das Melden — die Hülle trägt einen CallKit-Anruf.
    /// Diese Aufrufer laufen auf dem Hauptthread, und dort führt
    /// `aufHauptthread` sofort aus.
    func weichen(grund: String) { beenden(grund: "weichen_" + grund) }

    /// `providerDidReset`: Das System hat alle Anrufe fallen lassen, auch den
    /// des Kanals. Der Kanal bleibt — die Session gehört wieder dem SDK. Nur
    /// auf dem Hauptthread.
    func zurueckgesetzt() {
        let fuehrte = fuehrt || rueckgabeAusstehend
        fristenUhr?.cancel()
        fristenUhr = nil
        rueckgabeUhr?.cancel()
        rueckgabeUhr = nil
        fortsetzung?.resume(returning: false)
        fortsetzung = nil
        sperre.withLock {
            _fuehrt = false
            _uuid = nil
            _rueckgabeAusstehend = false
        }
        sessionAktiv = false
        guard fuehrte else { return }
        SpracheRaum.geteilt.diagMelden("systemanruf_zurueckgesetzt", [:])
        Self.zurueckgeben()
    }

    /// Der Anruf ist weg; die Session kommt mit `didDeactivate` zurück. Nur
    /// auf dem Hauptthread.
    func fortsetzen(grund: String) {
        fristenUhr?.cancel()
        fristenUhr = nil
        fortsetzung?.resume(returning: false)
        fortsetzung = nil
        sessionAktiv = false
        sperre.withLock {
            _fuehrt = false
            _uuid = nil
            _rueckgabeAusstehend = true
        }
        SpracheRaum.geteilt.diagMelden("systemanruf_beendet", ["grund": grund])
        let uhr = DispatchWorkItem { [weak self] in self?.rueckgabeAbschliessen(zwang: true) }
        rueckgabeUhr = uhr
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.rueckgabeFrist, execute: uhr)
    }

    /// `didDeactivate` nach dem Ende, oder die Uhr. Führt inzwischen ein
    /// 1:1-Anruf — der Kanal ist ihm gewichen —, gehört die Session ihm; sein
    /// Ende gibt sie zurück (`AnrufSitzung.sessionZurueckgeben`). Nur auf dem
    /// Hauptthread.
    func rueckgabeAbschliessen(zwang: Bool = false) {
        guard rueckgabeAusstehend else { return }
        rueckgabeUhr?.cancel()
        rueckgabeUhr = nil
        sperre.withLock { _rueckgabeAusstehend = false }
        guard !Anrufverwaltung.geteilt.callkitAktiv else { return }
        if zwang {
            NSLog("[PulseSprache] Systemanruf: CallKit hat die Session nicht abgegeben — Rückgabe trotzdem")
        }
        // Der Übergabeweg: erst sperren, dann freigeben — nur so richtet das
        // SDK die Session beim Wiederanlaufen neu ein (`engineWillEnable`).
        Anrufverwaltung.geteilt.maschineStellen(.none, "anhalten")
        Self.zurueckgeben()
    }

    // MARK: - Ausgabe

    /// Hörmuschel oder Lautsprecher bei führendem Systemanruf — der zweite
    /// Weg wie beim 1:1-Anruf (`AnrufSitzung.ausgabeAnwenden`): Ohne
    /// Automatik liest das SDK `isSpeakerOutputPreferred` nicht.
    func ausgabe(lautsprecher: Bool) {
        aufHauptthread { [self] in
            guard fuehrt, sessionAktiv else { return }
            Self.ausgabeAnwenden(lautsprecher: lautsprecher)
        }
    }

    /// Aus dem Routen-Beobachter des Kanals (`SpracheRaumSession.swift`):
    /// Ein Kopfhörer kam oder ging, das Auto verband sich — der Zwang folgt
    /// der Route, nach dem Wunsch, der im Kanal gilt.
    func routeGewechselt() {
        ausgabe(lautsprecher: AudioManager.shared.isSpeakerOutputPreferred)
    }

    /// Die Übersteuerung nach der Regel stellen — und nur, wenn die Route
    /// nicht schon so steht (`uebersteuerung`). Auf dem Hauptthread.
    static func ausgabeAnwenden(lautsprecher: Bool) {
        let s = AVAudioSession.sharedInstance()
        guard let wert = uebersteuerung(lautsprecher: lautsprecher,
                                        ausgaenge: s.currentRoute.outputs.map(\.portType),
                                        eingaenge: (s.availableInputs ?? []).map(\.portType))
        else { return }
        NSLog("[PulseSprache] Systemanruf: Ausgabe %@",
              wert == .speaker ? "Lautsprecher erzwungen" : "Systemwahl")
        do {
            try s.overrideOutputAudioPort(wert)
        } catch {
            NSLog("[PulseSprache] Systemanruf: Ausgabe stellen fehlgeschlagen: %@",
                error.localizedDescription)
        }
    }

    /// **Den Lautsprecher erzwingen — aber nur, wo es ihn zu erzwingen gibt:
    /// an den eingebauten Ausgängen.** Die Regel ohne Seiteneffekt; `true` =
    /// Zwang.
    ///
    /// **Der Befund, gegen den das steht** (03.12.2026, am Gerät): Mit
    /// AirPods kam der Kanal über den Lautsprecher; „Hörmuschel" wählen nahm
    /// den Zwang weg, und der Ton sprang in die AirPods.
    ///
    /// `overrideOutputAudioPort(.speaker)` heisst nicht „Lautsprecher statt
    /// Hörmuschel" — das ist `.defaultToSpeaker`, und das weicht jedem
    /// Kopfhörer (Apple: „routes to the speaker rather than the receiver if
    /// no other accessory such as headphones are in use"). Es heisst
    /// „Lautsprecher UND iPhone-Mikrofon, unachtet anderer Einstellungen".
    /// `isSpeakerOutputPreferred` des SDK aber meint nur das Erstere, und
    /// seine Vorgabe ist `true`. So wurde aus „Lautsprecher bevorzugt" bei
    /// JEDEM Beitritt der Zwang, und der Hinweistext der Einstellung
    /// („Mit Bluetooth-Kopfhörern gilt dann Telefonqualität") versprach etwas,
    /// das der Weg nicht hielt.
    ///
    /// Deshalb:
    /// - **Ein externer Ausgang in der Route gewinnt immer** — Bluetooth,
    ///   Kabel, Auto, AirPlay, und jeder Typ, den es heute noch nicht gibt.
    /// - **Steht der Zwang, zeigt die Route den Lautsprecher**, auch wenn
    ///   gerade ein Headset dazukam. Darum zählt auch dessen Eingang: Ein
    ///   verbundenes Headset oder Auto (an den wählbaren Eingängen erkannt)
    ///   nimmt den Zwang weg, und iOS leitet auf es um.
    /// - **Kein bekannter Ausgang** (mitten in einem Wechsel): nicht
    ///   eingreifen. Der Wechsel endet mit einer Meldung, und die wertet neu.
    /// - „Hörmuschel" zwingt nie.
    ///
    /// Dieselbe Regel gilt im Kanal-Weg des SDK von selbst (dort setzt das
    /// SDK nur `.defaultToSpeaker`); hier gleicht sie den Systemanruf an.
    static func sollZwingen(lautsprecher: Bool, ausgaenge: [AVAudioSession.Port],
                            eingaenge: [AVAudioSession.Port]) -> Bool {
        guard lautsprecher, !ausgaenge.isEmpty else { return false }
        return !ausgaenge.contains { auswaerts($0) } && !eingaenge.contains { headset($0) }
    }

    /// Was JETZT zu stellen ist — `nil`, wenn die Route schon stimmt. Die
    /// Regel ohne Seiteneffekt, wie `sollZwingen`.
    ///
    /// **Warum nicht einfach nach jedem Routenwechsel stellen.** Das Stellen
    /// löst selbst einen Routenwechsel aus, und der Beobachter des Kanals
    /// wertet neu — zwei, die einander anstossen. Also wird nur gestellt, was
    /// die Route WIRKLICH ändert: Der Zwang nur, wenn sie nicht schon den
    /// Lautsprecher zeigt; die Systemwahl nur, wenn sie ihn zeigt (sonst
    /// steht kein Zwang, den es aufzuheben galt). Nach der Änderung meldet
    /// iOS den Wechsel, die Regel findet den Zustand vor, den sie wollte,
    /// und stellt nichts mehr. Ein Zustand, der stimmt, bleibt in Ruhe —
    /// auch nach einer Unterbrechung, deren Ende die Route wechselt: Dann
    /// stimmt er womöglich nicht mehr, und gerade dann wird neu gestellt.
    static func uebersteuerung(lautsprecher: Bool, ausgaenge: [AVAudioSession.Port],
                               eingaenge: [AVAudioSession.Port]) -> AVAudioSession.PortOverride? {
        let aufLautsprecher = ausgaenge.contains(AVAudioSession.Port.builtInSpeaker)
        if sollZwingen(lautsprecher: lautsprecher, ausgaenge: ausgaenge, eingaenge: eingaenge) {
            return aufLautsprecher ? nil : .speaker
        }
        // `AVAudioSession.PortOverride.none` AUSGESCHRIEBEN: Ein nacktes `.none`
        // liest Swift hier als `Optional.none` — also „nichts tun" —, und der
        // Zwang bliebe stehen (Bau 36.1, 03.12.2026: Warnung des Compilers).
        return aufLautsprecher ? AVAudioSession.PortOverride.none : nil
    }

    /// Weder Lautsprecher noch Hörmuschel — also alles, was auswärts spielt.
    private static func auswaerts(_ port: AVAudioSession.Port) -> Bool {
        port != .builtInSpeaker && port != .builtInReceiver
    }

    /// Ein Eingang, der zu einem Headset oder Auto gehört. Bluetooth am Namen
    /// statt an einer Liste: die Route meldet unter iOS 26/27 Typen, die es
    /// früher nicht gab, und alle beginnen so (`FunkLage.lesen`).
    private static func headset(_ port: AVAudioSession.Port) -> Bool {
        if port.rawValue.hasPrefix("Bluetooth") { return true }
        return [AVAudioSession.Port.headsetMic, .usbAudio, .carAudio].contains(port)
    }

    // MARK: - Rückgabe

    /// `.default`; ohne Mikrofon-Erlaubnis nur die Ausgabe (sonst wirft das
    /// SDK `deviceAccessDenied`, und man hörte nicht einmal).
    static func maschineFreigeben() {
        let ziel = Anrufverwaltung.mikrofonErlaubt()
            ? AudioEngineAvailability.default
            : AudioEngineAvailability(isInputAvailable: false, isOutputAvailable: true)
        Anrufverwaltung.geteilt.maschineStellen(ziel, "freigeben")
    }

    /// An das SDK zurück: Übersteuerung weg, Automatik an, Maschine frei —
    /// und der Bluetooth-Weg gleicht neu ab: Die Übernahme hatte ihn
    /// losgelassen (`SpracheSystemanruf.swift::uebernehmen`), und jede andere
    /// Stelle, die die Automatik wieder anstellt, stösst ihn an.
    static func zurueckgeben() {
        try? AVAudioSession.sharedInstance().overrideOutputAudioPort(.none)
        AudioManager.shared.audioSession.isAutomaticConfigurationEnabled = true
        maschineFreigeben()
        StreamTonSitzung.geteilt.automatikAn(grund: "systemanruf")
        SpracheRaum.geteilt.funkHqAnstossen("systemanruf")
    }
}
