import AVFoundation
import LiveKit
import UIKit

/// Was die Audio-Session der Hülle tut, während der Raum steht — beobachtet,
/// nicht gesteuert; Ausnahmen unter den Beobachtern sind der
/// Ausgabe-Schalter (`ausgabe`), der zur Route gehört, die der
/// Routen-Beobachter meldet, und dessen Anstoss an den Systemanruf (seit dem
/// 03.12.2026, `routeGewechselt`: der Lautsprecher-Zwang folgt der Route).
/// Seit dem Systemanruf steht hier zusätzlich das Aufräumen (`raumLoesen`),
/// s. unten.
///
/// **Warum eine eigene Datei.** Die Beobachter hier stossen nur an — was sie
/// anstossen, entscheidet der Mikrofon-Wächter (`SpracheMikroWache.swift`).
/// Zusammen mit der Steuerung lag `SpracheRaum.swift` über der Grössen-Policy
/// (`PLAN.md` §12.1). Reine Verschiebung, Verhalten unverändert;
/// `sessionBeobachter` liegt weiter am Typ, weil eine Erweiterung keine
/// gespeicherte Eigenschaft tragen kann.
extension SpracheRaum {
    /// Horcht auf Routenwechsel UND Unterbrechungen der Session — einmal fuers
    /// ganze Leben des Singletons, nicht je Beitritt (beide haengen am
    /// einen Merker, sie werden zusammen angelegt).
    ///
    /// **Der Routenwechsel ist ASYNCHRON, und das war eine Messfalle.** Am
    /// 2026-10-10 am Gerät gemessen lagen zwischen `setCategory` und dem
    /// `routeChangeNotification` mit der neuen Route 8–17 ms. Wer die Route
    /// direkt nach dem Umschalten liest, liest deshalb noch die alte — genau
    /// diese Zahl stand stundenlang als Beleg dafür, dass der Schalter nicht
    /// trägt. Die Oberfläche braucht die Wahrheit ausserdem auch dann, wenn
    /// sie den Wechsel nicht selbst ausgelöst hat (Kopfhörer rein, AirPods).
    func sessionBeobachtenFallsNoetig() {
        SpracheFunkHq.geteilt.maschinenBeobachtenFallsNoetig()
        guard sessionBeobachter == nil else { return }
        sessionBeobachter = NotificationCenter.default.addObserver(
            forName: AVAudioSession.routeChangeNotification, object: nil, queue: nil
        ) { [weak self] n in
            guard let self else { return }
            let grund = n.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt ?? 99
            NSLog("[PulseSprache] Routenwechsel grund=%lu neu=%@ kat=%@ modus=%@ opt=%lu funk=%@",
                  grund, routeJetzt(),
                  AVAudioSession.sharedInstance().category.rawValue,
                  AVAudioSession.sharedInstance().mode.rawValue,
                  AVAudioSession.sharedInstance().categoryOptions.rawValue,
                  funkFelder().map { "\($0.key)=\($0.value)" }.sorted().joined(separator: " "))
            // Führt der Systemanruf, hängt die Ausgabe an der Route: Ein
            // Kopfhörer kommt oder geht, und der Lautsprecher-Zwang folgt
            // (`SpracheSystemanrufSession.swift::routeGewechselt`). Vor der
            // Frage nach dem Raum: Der Anruf aktiviert die Session, bevor der
            // Raum steht, und der erste Wechsel der Route fällt genau dorthin.
            SpracheSystemanruf.geteilt.routeGewechselt()
            // Kopfhörer rein/raus, und jeder Kategoriewechsel (auch der
            // eigene): der Bluetooth-Weg folgt der Route (`SpracheFunkHq`).
            if raum != nil {
                SpracheFunkHq.geteilt.kopfhoererWeg()
                schickeEigenen()
                funkHqAnstossen("route")
                funkHqNachRoute()
            }
        }
        // **Eine Unterbrechung heisst: jemand anderes hat die Session.** Das
        // ist die Zeile, an der der Hoermuschel-Fehler hing — die Oberfläche
        // spielte ihren Beitritts-Ton, WebKit richtete dafür seine eigene,
        // nicht mischbare Session ein, und iOS nahm uns die unsere. Danach
        // bewegt kein `setCategory` mehr eine Route. Ohne diese Meldung sieht
        // genau das aus wie „der SDK-Schalter trägt nicht".
        //
        // `eingaenge` steht mit im Log, weil `AVAudioSession` nicht sagt, ob
        // sie aktiv ist: eine nicht aktivierte `.playAndRecord`-Session führt
        // keinen Eingang.
        NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification, object: nil, queue: nil
        ) { [weak self] n in
            guard let self, raum != nil else { return }
            let info = n.userInfo ?? [:]
            let roh = info[AVAudioSessionInterruptionTypeKey] as? UInt ?? 99
            let optionen = info[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
            let weiter = AVAudioSession.InterruptionOptions(rawValue: optionen).contains(.shouldResume)
            let grund = info[AVAudioSessionInterruptionReasonKey] as? UInt ?? 99
            NSLog("[PulseSprache] Unterbrechung art=%@ route=%@ engine=%@ eing=%@",
                  roh == 1 ? "begonnen" : (roh == 0 ? "beendet" : "\(roh)"),
                  routeJetzt(),
                  AudioManager.shared.isEngineRunning ? "laeuft" : "aus",
                  AVAudioSession.sharedInstance().currentRoute.inputs
                      .map { $0.portType.rawValue }.joined(separator: ","))
            diagMelden(roh == 1 ? "unterbrechung_beginn" : "unterbrechung_ende",
                       ["grund": grund, "shouldResume": weiter])
            wache.unterbrechung(begonnen: roh == 1)
        }
        // **Die Mediendienste starten neu** (selten, aber dann ist ALLES weg:
        // Session, Maschine, Routen). Die Wächter-Leiter heilt das wie jeden
        // anderen Ausfall; gemeldet wird es eigens, weil es ein Anlass für den
        // Diagnosebericht ist.
        NotificationCenter.default.addObserver(
            forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: nil
        ) { [weak self] _ in
            guard let self, raum != nil else { return }
            diagMelden("media_reset", [:])
            wache.anstossen("media_reset")
        }
        // Zurück im Vordergrund: sofort nachsehen, ob das Mikrofon noch liefert
        // — der Nutzer schaut gerade hin, und ein toter Kanal soll nicht erst
        // nach dem nächsten Takt auffallen.
        NotificationCenter.default.addObserver(
            forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil
        ) { [weak self] _ in
            guard let self else { return }
            // Der Merker IMMER, auch ohne Raum — sonst bliebe er nach einem
            // Verlassen im Hintergrund auf „hinten" stehen (Gegenprüfung 2, U1).
            wache.vordergrund(true)
            if raum != nil { wache.anstossen("vordergrund") }
        }
        // Im Hintergrund greift der Wächter nicht in die Kette ein — iOS lehnt
        // dort das Aktivieren gegen einen fremden Halter ab (Gegenprüfung T1).
        NotificationCenter.default.addObserver(
            forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil
        ) { [weak self] _ in
            self?.wache.vordergrund(false)
        }
    }

    /// Lautsprecher oder Hörmuschel — der Schalter, um den es beim ganzen
    /// Umbau geht (`isSpeakerOutputPreferred`, Doc-Kommentar des SDK: „Set to
    /// `false` if the receiver is preferred instead of the speaker").
    ///
    /// **Er wirkt NICHT, solange ein Anruf die Session führt** — führt CallKit,
    /// ist die Konfiguration des SDK abgeschaltet und die Hülle stellt die
    /// Route des Anrufs selbst; der Wunsch hier bleibt liegen und gilt nach
    /// dem Anruf. Läuft der Anruf ohne CallKit, teilen sich beide den Schalter
    /// des SDK, und der Wunsch wird nur gemerkt (`AnrufSitzung.swift`). Die
    /// Route wird hier NICHT gemeldet: sie wechselt asynchron (8–17 ms, am
    /// Gerät gemessen), ein Lesen hier läse den alten Wert. Die Wahrheit
    /// schickt der Routen-Beobachter.
    func ausgabe(_ weg: String) {
        let lautsprecher = weg != "hoermuschel"
        if !Anrufverwaltung.geteilt.kanalWunschMerken(lautsprecher: lautsprecher) {
            AudioManager.shared.isSpeakerOutputPreferred = lautsprecher
        }
        NSLog("[PulseSprache] Ausgabe '%@' gewuenscht", weg)
        // Führt der Systemanruf, liest das SDK seinen Schalter nicht — dann
        // stellt die Übersteuerung die Route (`SpracheSystemanrufSession.swift`).
        SpracheSystemanruf.geteilt.ausgabe(lautsprecher: lautsprecher)
        schickeEigenen()
    }

    // MARK: - Aufräumen

    /// Nimmt `r` als laufenden Raum heraus, falls er es noch ist. Bis zum
    /// Systemanruf (2026-11-26) stand die Funktion in `SpracheRaum.swift`;
    /// sie zog hierher, weil sie mit dem Raum endet und diese Datei die
    /// Session-Seite des Raums ist — und weil `SpracheRaum.swift` sonst über
    /// der Grössen-Policy läge. Wortgleich bis auf die Zeilen für den
    /// Systemanruf. Intern statt privat, und `raum`, `kanalId` und
    /// `kanalName` sind ohne `private(set)`: `private` gilt in Swift je
    /// Datei, und `verlassen` und `raumAbgerissen` rufen sie aus
    /// `SpracheRaum.swift`.
    func raumLoesen(_ r: Room) {
        guard raum === r else { return }
        raum = nil
        // Die unter CarPlay vorgewärmte Aufnahme gilt nur für diesen Raum.
        Self.vorwaermenBeenden()
        TonMessung.geteilt.beenden()
        SpracheFunkHq.geteilt.raumWeg()
        // Führt ein Systemanruf, endet er hier — die Session kommt mit
        // `didDeactivate` zurück (`SpracheSystemanrufSession.swift`).
        SpracheSystemanruf.geteilt.beenden(grund: "raum_weg")
        StreamTonVerwaltung.geteilt.echoAnstossen()
        wache.beenden()
        kanalId = nil
        kanalName = ""
        // Was die Moderation in DIESEM Kanal geschaltet hat, gilt im nächsten nicht.
        DispatchQueue.main.async { SpracheStand.geteilt.erzwungenSetzen(stumm: [], taub: []) }
        // Der Begrenzer gehört zum Sprachkanal; der nächste Beitritt hängt ihn
        // wieder ein, wenn die Einstellung es will (`SpracheRaumTaub.swift`).
        tonFaden.async { Self.begrenzerSetzen(false) }
        // Das Bild-in-Bild-Fenster zeigt diesen Raum — es geht mit ihm.
        DispatchQueue.main.async { SpracheBildImBild.geteilt.raumWeg(r) }
        SpracheLiveAktivitaet.beenden(sitzung: sitzung)
    }
}
