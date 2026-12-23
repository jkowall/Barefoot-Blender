import AuthenticationServices
import Capacitor
import UIKit

/// Shows a sign-in page and hands the return address to the app (src/auth/native.ts).
///
/// Never SFSafariViewController, which @capacitor/browser uses: a link in it does not open an app, not
/// even the one that shows it. Apple's sign-in window does hand an https address back, from iOS 17.4,
/// when the domain names this app under `webcredentials`. Otherwise Safari itself opens, where the link
/// on the last page opens the app as a Universal Link.
@objc(SignInPlugin)
public class SignInPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    public let identifier = "SignInPlugin"
    public let jsName = "SignIn"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise)
    ]

    private var session: ASWebAuthenticationSession?
    private var activeObserver: NSObjectProtocol?

    /// Resolves once the page is showing. The return address arrives as `appUrlOpen`, like a Universal
    /// Link. `closed` says that the person came back without one.
    @objc func open(_ call: CAPPluginCall) {
        guard let url = call.getString("url").flatMap(URL.init(string:)),
              let host = call.getString("returnHost"),
              let path = call.getString("returnPath") else {
            call.reject("Must provide a url, returnHost and returnPath")
            return
        }
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.session?.cancel()
            self.session = nil
            guard #available(iOS 17.4, *) else {
                self.openInSafari(url, call)
                return
            }
            let session = ASWebAuthenticationSession(url: url, callback: .https(host: host, path: path)) { [weak self] address, error in
                DispatchQueue.main.async { self?.finish(url, address, error) }
            }
            session.presentationContextProvider = self
            if session.start() {
                self.session = session
                call.resolve()
            } else {
                self.openInSafari(url, call)
            }
        }
    }

    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }

    private func finish(_ url: URL, _ address: URL?, _ error: Error?) {
        session = nil
        if let address {
            NotificationCenter.default.post(name: .capacitorOpenUniversalLink, object: ["url": address as NSURL] as [String: Any?])
            return
        }
        // A cancel by the person gives no reason. With one, iOS refused the return address, for example
        // because the phone has not read the domain's file yet.
        if let info = (error as NSError?)?.userInfo, info[NSLocalizedFailureReasonErrorKey] != nil || info[NSDebugDescriptionErrorKey] != nil {
            openInSafari(url, nil)
            return
        }
        notifyListeners("closed", data: nil)
    }

    private func openInSafari(_ url: URL, _ call: CAPPluginCall?) {
        UIApplication.shared.open(url) { [weak self] opened in
            guard opened else {
                call?.reject("Unable to display URL")
                if call == nil { self?.notifyListeners("closed", data: nil) }
                return
            }
            self?.watchForReturn()
            call?.resolve()
        }
    }

    /// Safari reports nothing, so coming back to the app counts as closing it. A return address that
    /// arrives at the same moment still finishes the sign-in.
    private func watchForReturn() {
        if let activeObserver { NotificationCenter.default.removeObserver(activeObserver) }
        activeObserver = NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            guard let self else { return }
            if let observer = self.activeObserver { NotificationCenter.default.removeObserver(observer) }
            self.activeObserver = nil
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
                self?.notifyListeners("closed", data: nil)
            }
        }
    }
}
