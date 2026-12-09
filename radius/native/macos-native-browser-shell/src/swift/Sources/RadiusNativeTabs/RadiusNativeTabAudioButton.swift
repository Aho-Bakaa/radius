import AppKit
import QuartzCore

final class RadiusNativeTabAudioButton: RadiusNativeTabChromeButton {
  var onPress: (() -> Void)?
  var onVisibilityProgressChanged: (() -> Void)?
  private static let sharedClock = RadiusRowAnimationClock()
  private let clock: RadiusRowAnimationClock
  private var presented = false
  private var from: CGFloat = 0
  private var elapsed: Double = 0
  private(set) var visibilityProgress: CGFloat = 0
  private var artworkMuted: Bool?
  private var artwork: NSImage?
  private weak var artworkCell: NSCell?
  private(set) var debugArtworkUpdateCount = 0

  init(clock: RadiusRowAnimationClock? = nil) {
    self.clock = clock ?? Self.sharedClock
    super.init(label: "Mute Tab")
    setGlyphHidden(true)
    imagePosition = .imageOnly
    imageScaling = .scaleNone
    contentTintColor = .labelColor
    target = self
    action = #selector(pressed)
    isHidden = true; isEnabled = false; alphaValue = 0
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  func update(muted: Bool, tabId: Int) {
    let label = muted ? "Unmute Tab" : "Mute Tab"
    let size = NSSize(width: 14, height: 14)
    // Only artwork is memoized, per control. Replaced cells/images and failed
    // symbol creation must still be repaired; style and visibility are separate.
    if artworkMuted != muted || artwork == nil || image !== artwork
      || cell !== artworkCell || image?.size != size {
      let next = NSImage(systemSymbolName: muted ? "speaker.slash.fill" : "speaker.wave.3.fill",
        accessibilityDescription: label)
      next?.size = size
      image = next
      artwork = next; artworkMuted = muted; artworkCell = cell
      debugArtworkUpdateCount += 1
    }
    let identity = "tab-audio:\(tabId)"
    if interactionIdentity != identity { interactionIdentity = identity }
    if accessibilityLabel() != label { setAccessibilityLabel(label) }
    let identifier = "radius.native-shell.tab-audio.\(tabId)"
    if accessibilityIdentifier() != identifier { setAccessibilityIdentifier(identifier) }

    // Sidebar discovery consumes toolTip and installs the shared native entry.
    // Do not recreate an OS tooltip on every unchanged row/hover publication.
    if let content = RadiusNativeTooltip.content(for: self) {
      if content != .init(title: label) || toolTip != nil {
        RadiusNativeTooltip.install(on: self, title: label)
      }
    } else if toolTip != label {
      toolTip = label
    }
  }

  func setPresented(_ visible: Bool, animated: Bool = true) {
    guard visible != presented else {
      if reducedMotion || !animated { finishVisibility() }
      return
    }
    presented = visible
    isEnabled = visible
    setAccessibilityHidden(!visible)
    from = visibilityProgress; elapsed = 0
    clock.stop(self)
    guard animated, !reducedMotion, window != nil else { finishVisibility(); return }
    isHidden = false
    if !clock.start(self, view: self, tick: { [weak self] in self?.advance(by: $0) }) {
      finishVisibility()
    }
  }

  override func viewWillMove(toWindow newWindow: NSWindow?) {
    if newWindow == nil { finishVisibility() }
    super.viewWillMove(toWindow: newWindow)
  }

  private func advance(by delta: Double) {
    elapsed += delta
    let fraction = min(1, elapsed / (RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000))
    let eased = CGFloat(1 - pow(1 - fraction, 3))
    applyVisibility(from + ((presented ? 1 : 0) - from) * eased)
    if fraction >= 1 { finishVisibility() }
  }

  private func applyVisibility(_ progress: CGFloat) {
    visibilityProgress = progress
    CATransaction.begin(); CATransaction.setDisableActions(true)
    alphaValue = progress
    let scale = 0.8 + 0.2 * progress
    layer?.transform = CATransform3DMakeScale(scale, scale, 1)
    CATransaction.commit()
    onVisibilityProgressChanged?()
  }

  private func finishVisibility() {
    clock.stop(self)
    applyVisibility(presented ? 1 : 0)
    isHidden = !presented
  }

  @objc private func pressed() {
    guard !isHidden, isEnabled, let interactionIdentity, canActivate(identity: interactionIdentity) else { return }
    onPress?()
  }
}
