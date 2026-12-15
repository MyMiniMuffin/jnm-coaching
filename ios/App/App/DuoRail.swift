import SwiftUI
import UIKit
import WebKit

// MARK: - Items

/// One rail destination. Ids mirror `NAV_ITEMS` in `src/lib/config.js`; the web
/// layer sends the live list (labels included) with every state message.
struct DuoRailItem: Equatable, Identifiable {
    let id: String
    let label: String

    /// SF Symbol per known id. `.symbolVariant(.fill)` marks the active tab.
    var symbol: String { Self.symbols[id] ?? "circle" }

    static let symbols: [String: String] = [
        "dashboard": "house",
        "gallery": "camera",
        "diet": "fork.knife",
        "workout": "dumbbell",
        "checkin": "list.clipboard",
    ]

    /// Shown until the web layer reports its own list.
    static let defaults: [DuoRailItem] = [
        DuoRailItem(id: "dashboard", label: "Hjem"),
        DuoRailItem(id: "gallery", label: "Galleri"),
        DuoRailItem(id: "diet", label: "Mat"),
        DuoRailItem(id: "workout", label: "Trening"),
        DuoRailItem(id: "checkin", label: "Rapport"),
    ]
}

// MARK: - Metrics

/// Rail geometry, ported 1:1 from the old CSS (`html[data-shell="rail"]` in
/// `src/index.css`) so the layout the web rail had is unchanged:
/// - 48pt buttons, 58pt wide capsule, back circle on top, tabs pinned to the bottom
/// - the rail lives in the status column (`--app-rail-col`), nudged ≤5pt left
/// - top clearance under the status cluster (`--app-rail-status-clearance`)
///
/// `DuoRailMetrics.reserveWidth` equals `--app-rail-col`, so web content keeps
/// reserving the same space with its existing CSS.
struct DuoRailMetrics {
    static let buttonSize: CGFloat = 48
    static let capsuleWidth: CGFloat = 58 // 3rem + 0.5rem + 2px
    static let minColumnWidth: CGFloat = capsuleWidth + 12 // + 0.75rem
    static let unfoldedMinWidth: CGFloat = 700
    static let expandedItemWidth: CGFloat = 68
    static let expandedTargetItemHeight: CGFloat = 58
    static let expandedLensCornerRadius: CGFloat = 18
    static let expandedShadowMargin: CGFloat = 24

    struct ExpandedLayout {
        let itemWidth: CGFloat
        let itemHeight: CGFloat
        let tabGap: CGFloat
        let capsuleInset: CGFloat
        let iconSize: CGFloat
        let labelSize: CGFloat
        let contentSpacing: CGFloat

        var capsuleWidth: CGFloat { itemWidth + capsuleInset * 2 }
        var step: CGFloat { itemHeight + tabGap }

        func capsuleHeight(itemCount: Int) -> CGFloat {
            let n = CGFloat(max(itemCount, 0))
            return n * itemHeight + max(n - 1, 0) * tabGap + capsuleInset * 2
        }
    }

    var size: CGSize
    var safeArea: UIEdgeInsets
    var keyboardTop: CGFloat?
    var itemCount: Int
    var showsBack: Bool
    var isExpanded: Bool = false

    /// Folded landscape (`max-height: 500px` + landscape) — everything tightens.
    var isCompact: Bool { size.height <= 500 && size.width > size.height }
    var isUnfolded: Bool { size.width >= Self.unfoldedMinWidth }
    var keyboardVisible: Bool { keyboardTop != nil }

    var columnWidth: CGFloat { max(safeArea.right, Self.minColumnWidth) }

    /// `--app-rail-status-nudge`: clamp(0, (inset - 20) * 100, 5)
    var nudge: CGFloat { min(max((safeArea.right - 20) * 100, 0), 5) }

    /// `--app-rail-status-clearance`; the unfolded rule wins over compact (CSS order).
    var statusClearance: CGFloat {
        let raw = (safeArea.right - 20) * 100
        if isUnfolded { return max(52, min(124, raw)) }
        if isCompact { return max(4, min(40, raw)) }
        return max(52, min(172, raw))
    }

    var topPadding: CGFloat { safeArea.top + statusClearance }

    var bottomPadding: CGFloat {
        let base: CGFloat = isCompact ? 5.6 : 12
        return keyboardVisible ? base : max(base, safeArea.bottom)
    }

    var stackGap: CGFloat { isCompact ? 4 : 12 }
    var tabGap: CGFloat { isCompact ? 0 : 2 }
    /// Inner padding (4pt, 2pt compact) + 1pt hairline, as in the CSS capsule.
    var capsuleInset: CGFloat { (isCompact ? 2 : 4) + 1 }

    /// The rail follows the visible area: the keyboard shortens it.
    var availableHeight: CGFloat {
        guard let keyboardTop else { return size.height }
        return max(0, min(size.height, keyboardTop))
    }

    var tabsHeight: CGFloat {
        let n = CGFloat(max(itemCount, 0))
        return n * Self.buttonSize + max(n - 1, 0) * tabGap + capsuleInset * 2
    }

    var requiredHeight: CGFloat {
        topPadding + (showsBack ? Self.buttonSize + stackGap : 0) + tabsHeight + bottomPadding
    }

    var collapsedCapsuleWidth: CGFloat { Self.buttonSize + capsuleInset * 2 }
    var capsuleTrailingMargin: CGFloat { max(0, (columnWidth - collapsedCapsuleWidth) / 2) }

    var maxTabsHeight: CGFloat {
        max(0, availableHeight - topPadding - (showsBack ? Self.buttonSize + stackGap : 0) - bottomPadding)
    }

    var expandedLayout: ExpandedLayout {
        let n = max(itemCount, 1)
        let gaps = max(n - 1, 0)
        let baseInset = capsuleInset
        let baseGap = tabGap
        let baseHeight = Self.buttonSize
        let baseTotal = CGFloat(n) * baseHeight + CGFloat(gaps) * baseGap + baseInset * 2
        var remaining = max(0, maxTabsHeight - baseTotal)

        let targetInset: CGFloat = isCompact ? 4 : 6
        let extraInset = min(max(0, targetInset - baseInset), floor(remaining / 2))
        let inset = baseInset + extraInset
        remaining -= extraInset * 2

        let minGapBoost: CGFloat = gaps > 0 ? min(2, floor(remaining / CGFloat(gaps))) : 0
        var gap = baseGap + minGapBoost
        remaining -= minGapBoost * CGFloat(gaps)

        let extraHeight = min(
            max(0, Self.expandedTargetItemHeight - baseHeight),
            floor(remaining / CGFloat(n))
        )
        let height = baseHeight + extraHeight
        remaining -= extraHeight * CGFloat(n)

        let targetGap: CGFloat = isCompact ? 4 : 6
        if gaps > 0, gap < targetGap {
            let moreGap = min(targetGap - gap, floor(remaining / CGFloat(gaps)))
            gap += moreGap
        }

        let tight = height < 54
        return ExpandedLayout(
            itemWidth: Self.expandedItemWidth,
            itemHeight: height,
            tabGap: gap,
            capsuleInset: inset,
            iconSize: tight ? 19 : 21,
            labelSize: tight ? 10 : 11,
            contentSpacing: tight ? 2 : 3
        )
    }

    /// Wide enough to hold the expanded capsule and its glass/shadow without clipping.
    var containerWidth: CGFloat {
        let needed = max(
            columnWidth,
            capsuleTrailingMargin + expandedLayout.capsuleWidth + Self.expandedShadowMargin
        )
        let limit = max(0, size.width - nudge)
        return size.width > 0 ? min(limit, needed) : needed
    }

    /// Nothing is clipped or scrolled: if it does not fit (landscape + keyboard) it hides.
    var fits: Bool { availableHeight >= requiredHeight }

    var collapsedCapsuleRect: CGRect {
        let width = collapsedCapsuleWidth
        let height = tabsHeight
        return CGRect(
            x: containerWidth - capsuleTrailingMargin - width,
            y: availableHeight - bottomPadding - height,
            width: width,
            height: height
        )
    }

    var expandedCapsuleRect: CGRect {
        let expanded = expandedLayout
        let width = expanded.capsuleWidth
        let height = expanded.capsuleHeight(itemCount: itemCount)
        return CGRect(
            x: containerWidth - capsuleTrailingMargin - width,
            y: availableHeight - bottomPadding - height,
            width: width,
            height: height
        )
    }

    func itemIndex(at point: CGPoint, expanded: Bool) -> Int? {
        guard itemCount > 0 else { return nil }
        let rect = expanded ? expandedCapsuleRect : collapsedCapsuleRect
        let hitBounds = expanded
            ? rect.insetBy(dx: -44, dy: -32)
            : rect.insetBy(dx: -8, dy: -8)
        guard hitBounds.contains(point) else { return nil }

        let inset = expanded ? expandedLayout.capsuleInset : capsuleInset
        let gap = expanded ? expandedLayout.tabGap : tabGap
        let step = expanded ? expandedLayout.step : Self.buttonSize + tabGap
        guard step > 0 else { return nil }

        let dy = point.y - (rect.minY + inset)
        let raw = Int(floor((dy + gap / 2) / step))
        return min(max(raw, 0), itemCount - 1)
    }

    /// Interactive regions in the rail container's own coordinates (for hit testing).
    var interactiveRects: [CGRect] {
        guard fits else { return [] }
        var rects: [CGRect] = [isExpanded ? expandedCapsuleRect : collapsedCapsuleRect]
        if showsBack {
            let centerX = containerWidth - columnWidth / 2
            rects.append(CGRect(
                x: centerX - Self.buttonSize / 2,
                y: topPadding,
                width: Self.buttonSize,
                height: Self.buttonSize
            ))
        }
        return rects
    }
}

// MARK: - Model

final class DuoRailModel: ObservableObject {
    @Published var items: [DuoRailItem] = DuoRailItem.defaults
    @Published var activeId: String = "dashboard"
    @Published var showsBack = false
    /// Web says the shell is `rail` and the screen has navigation.
    @Published var isVisible = false
    @Published var size: CGSize = .zero
    @Published var safeArea: UIEdgeInsets = .zero
    @Published var keyboardTop: CGFloat?
    var isExpanded = false

    var onSelect: ((String) -> Void)?
    var onBack: (() -> Void)?

    var metrics: DuoRailMetrics {
        DuoRailMetrics(
            size: size,
            safeArea: safeArea,
            keyboardTop: keyboardTop,
            itemCount: items.count,
            showsBack: showsBack,
            isExpanded: isExpanded
        )
    }

    var isShown: Bool { isVisible && size != .zero && metrics.fits }
}

// MARK: - Liquid Glass

/// Liquid Glass on iOS 26+, an equivalent material capsule before that
/// (the old CSS look: translucent warm white, hairline, soft shadow).
private struct RailGlass<S: InsettableShape>: ViewModifier {
    let shape: S

    func body(content: Content) -> some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            content.glassEffect(.regular.interactive(), in: shape)
        } else {
            legacy(content)
        }
        #else
        legacy(content)
        #endif
    }

    private func legacy(_ content: Content) -> some View {
        content
            .background(shape.fill(DuoRailPalette.surface.opacity(0.82)))
            .background(.ultraThinMaterial, in: shape)
            .overlay(shape.strokeBorder(Color.black.opacity(0.08), lineWidth: 1))
            .shadow(color: Color.black.opacity(0.10), radius: 10, x: 0, y: 6)
    }
}

/// Lets the selection lens and the capsule blend as one piece of glass (iOS 26+).
private struct RailGlassContainer<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            GlassEffectContainer(spacing: 8) { content }
        } else {
            content
        }
        #else
        content
        #endif
    }
}

/// The sliding selection: a glass lens on iOS 26+, a white pill before that.
private struct RailSelectionLens: View {
    var cornerRadius: CGFloat = DuoRailMetrics.buttonSize / 2

    private var shape: RoundedRectangle {
        RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
    }

    var body: some View {
        #if compiler(>=6.2)
        if #available(iOS 26.0, *) {
            shape
                .fill(Color.clear)
                .glassEffect(.regular.tint(DuoRailPalette.accent.opacity(0.18)), in: shape)
        } else {
            disc
        }
        #else
        disc
        #endif
    }

    private var disc: some View {
        shape
            .fill(Color.white.opacity(0.78))
            .overlay(shape.strokeBorder(Color.black.opacity(0.06), lineWidth: 1))
            .shadow(color: Color.black.opacity(0.08), radius: 3, x: 0, y: 1)
    }
}

private enum DuoRailPalette {
    /// tailwind: surface.50, accent.hover, ink.muted, ink.DEFAULT
    static let surface = Color(red: 247 / 255, green: 247 / 255, blue: 244 / 255)
    static let accent = Color(red: 10 / 255, green: 87 / 255, blue: 138 / 255)
    static let inkMuted = Color(red: 82 / 255, green: 82 / 255, blue: 82 / 255)
    static let ink = Color(red: 23 / 255, green: 23 / 255, blue: 23 / 255)
}

// MARK: - SwiftUI view

private struct RailPressSession: Equatable {
    let initialId: String
    var hoveredId: String?
    var isScrubbing: Bool
}

private extension View {
    @ViewBuilder
    func onValueChange<V: Equatable>(of value: V, perform action: @escaping (V) -> Void) -> some View {
        if #available(iOS 17.0, *) {
            onChange(of: value) { _, newValue in action(newValue) }
        } else {
            onChange(of: value, perform: action)
        }
    }
}

struct DuoRailView: View {
    private static let coordinateSpaceName = "duo-rail"
    private static let scrubThresholdSquared: CGFloat = 100

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ObservedObject var model: DuoRailModel
    @GestureState private var isPressing = false
    @State private var pressSession: RailPressSession?

    private var motionAnimation: Animation? {
        reduceMotion ? nil : .spring(response: 0.28, dampingFraction: 1.0)
    }

    var body: some View {
        let m = model.metrics
        VStack(alignment: .trailing, spacing: m.stackGap) {
            if model.showsBack {
                backButton
                    .frame(width: m.collapsedCapsuleWidth)
            }
            Spacer(minLength: 0)
            tabs(m)
        }
        .padding(.top, m.topPadding)
        .padding(.bottom, m.bottomPadding)
        .padding(.trailing, m.capsuleTrailingMargin)
        .frame(width: m.containerWidth, height: m.availableHeight, alignment: .topTrailing)
        .coordinateSpace(name: Self.coordinateSpaceName)
        .opacity(model.isShown ? 1 : 0)
        .allowsHitTesting(model.isShown)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: model.isShown)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: model.showsBack)
        .onValueChange(of: isPressing) { pressing in
            model.isExpanded = pressing
            if !pressing {
                pressSession = nil
            }
        }
        // Fixed-size content is centred inside the safe-area rect, which shifted the
        // rail ~(left - right inset)/2 into the page. A flexible root lets
        // ignoresSafeArea hand it the full column, so all padding above is exact.
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .ignoresSafeArea()
        .preferredColorScheme(.light)
    }

    private var backButton: some View {
        Button {
            model.onBack?()
        } label: {
            Image(systemName: "chevron.left")
                .font(.system(size: 20, weight: .semibold))
                .foregroundColor(DuoRailPalette.ink)
                .frame(width: DuoRailMetrics.buttonSize, height: DuoRailMetrics.buttonSize)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .modifier(RailGlass(shape: Circle()))
        .accessibilityLabel("Tilbake")
        .accessibilityIdentifier("duo-rail-back")
        .transition(.opacity)
    }

    private func tabs(_ m: DuoRailMetrics) -> some View {
        let expanded = m.expandedLayout
        let isExpanded = isPressing
        let itemWidth = isExpanded ? expanded.itemWidth : DuoRailMetrics.buttonSize
        let itemHeight = isExpanded ? expanded.itemHeight : DuoRailMetrics.buttonSize
        let tabGap = isExpanded ? expanded.tabGap : m.tabGap
        let capsuleInset = isExpanded ? expanded.capsuleInset : m.capsuleInset
        let step = itemHeight + tabGap
        let lensCornerRadius: CGFloat = isExpanded
            ? DuoRailMetrics.expandedLensCornerRadius
            : DuoRailMetrics.buttonSize / 2
        let capsuleCornerRadius = lensCornerRadius + capsuleInset

        let activeIndex = model.items.firstIndex { $0.id == model.activeId }
        let hoveredIndex = isExpanded
            ? pressSession?.hoveredId.flatMap { id in model.items.firstIndex { $0.id == id } }
            : nil
        let lensIndex = hoveredIndex ?? activeIndex
        let highlightedId = lensIndex.map { model.items[$0].id }

        return RailGlassContainer {
            ZStack(alignment: .top) {
                RailSelectionLens(cornerRadius: lensCornerRadius)
                    .frame(width: itemWidth, height: itemHeight)
                    .offset(y: CGFloat(lensIndex ?? 0) * step)
                    .opacity(lensIndex == nil ? 0 : 1)
                    .animation(motionAnimation, value: lensIndex)
                VStack(spacing: tabGap) {
                    ForEach(model.items) { item in
                        tabButton(
                            item,
                            isHighlighted: item.id == highlightedId,
                            isExpanded: isExpanded,
                            expanded: expanded,
                            itemWidth: itemWidth,
                            itemHeight: itemHeight,
                            cornerRadius: lensCornerRadius
                        )
                    }
                }
            }
            .padding(capsuleInset)
            .modifier(RailGlass(shape: RoundedRectangle(cornerRadius: capsuleCornerRadius, style: .continuous)))
            .animation(motionAnimation, value: isExpanded)
        }
        .contentShape(RoundedRectangle(cornerRadius: capsuleCornerRadius, style: .continuous))
        .highPriorityGesture(tabGesture(m))
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Hovednavigasjon")
    }

    private func tabButton(
        _ item: DuoRailItem,
        isHighlighted: Bool,
        isExpanded: Bool,
        expanded: DuoRailMetrics.ExpandedLayout,
        itemWidth: CGFloat,
        itemHeight: CGFloat,
        cornerRadius: CGFloat
    ) -> some View {
        let isActive = item.id == model.activeId
        return Button {
            model.onSelect?(item.id)
        } label: {
            VStack(spacing: isExpanded ? expanded.contentSpacing : 0) {
                Image(systemName: item.symbol)
                    .symbolVariant(isHighlighted ? .fill : .none)
                    .font(.system(size: isExpanded ? expanded.iconSize : 21, weight: isHighlighted ? .semibold : .regular))
                if isExpanded {
                    Text(item.label)
                        .font(.system(size: expanded.labelSize, weight: isHighlighted ? .semibold : .medium))
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 4)
                        .accessibilityHidden(true)
                        .transition(.opacity)
                }
            }
            .foregroundColor(isHighlighted ? DuoRailPalette.accent : DuoRailPalette.inkMuted)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: isHighlighted)
            .frame(width: itemWidth, height: itemHeight)
            .contentShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(item.label)
        .accessibilityAddTraits(isActive ? .isSelected : [])
        .accessibilityIdentifier("duo-rail-\(item.id)")
    }

    private func tabGesture(_ m: DuoRailMetrics) -> some Gesture {
        DragGesture(minimumDistance: 0, coordinateSpace: .named(Self.coordinateSpaceName))
            .updating($isPressing) { _, state, _ in
                if !state { state = true }
            }
            .onChanged { value in
                handlePressChanged(value, metrics: m)
            }
            .onEnded { value in
                handlePressEnded(value, metrics: m)
            }
    }

    private func handlePressChanged(_ value: DragGesture.Value, metrics m: DuoRailMetrics) {
        if pressSession == nil {
            guard let index = m.itemIndex(at: value.startLocation, expanded: false),
                  model.items.indices.contains(index)
            else { return }
            let id = model.items[index].id
            pressSession = RailPressSession(initialId: id, hoveredId: id, isScrubbing: false)
        }

        guard var session = pressSession else { return }
        let dx = value.translation.width
        let dy = value.translation.height
        if !session.isScrubbing && (dx * dx + dy * dy) >= Self.scrubThresholdSquared {
            session.isScrubbing = true
        }
        if session.isScrubbing {
            if let index = m.itemIndex(at: value.location, expanded: true),
               model.items.indices.contains(index) {
                session.hoveredId = model.items[index].id
            } else {
                session.hoveredId = nil
            }
        }
        if session != pressSession {
            pressSession = session
        }
    }

    private func handlePressEnded(_ value: DragGesture.Value, metrics m: DuoRailMetrics) {
        let session = pressSession
        pressSession = nil

        let targetId: String?
        if let session {
            if session.isScrubbing {
                if let index = m.itemIndex(at: value.location, expanded: true),
                   model.items.indices.contains(index) {
                    targetId = model.items[index].id
                } else {
                    targetId = nil
                }
            } else {
                targetId = session.initialId
            }
        } else {
            let dx = value.translation.width
            let dy = value.translation.height
            let scrubbed = (dx * dx + dy * dy) >= Self.scrubThresholdSquared
            let point = scrubbed ? value.location : value.startLocation
            if let index = m.itemIndex(at: point, expanded: scrubbed),
               model.items.indices.contains(index) {
                targetId = model.items[index].id
            } else {
                targetId = nil
            }
        }

        if let targetId {
            model.onSelect?(targetId)
        }
    }
}

// MARK: - UIKit host

/// Only the pills take touches; the rest of the rail column is the page below.
private final class DuoRailContainerView: UIView {
    var interactiveRects: () -> [CGRect] = { [] }

    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        interactiveRects().contains { $0.insetBy(dx: -4, dy: -4).contains(point) }
    }
}

/// Forwards script messages without letting the user-content controller retain
/// the rail (and through it the view controller).
private final class WeakScriptMessageHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?

    init(_ target: WKScriptMessageHandler) {
        self.target = target
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(userContentController, didReceive: message)
    }
}

/// Native iPhone Duo navigation rail: a SwiftUI (Liquid Glass) overlay above the
/// Capacitor web view. The web app stays the source of truth for the active tab
/// and back action; this class only mirrors state in and forwards taps out.
///
/// ```
/// web → native   webkit.messageHandlers.jnmRail.postMessage({type:'state', ...})
/// native → web   window 'jnm:rail' CustomEvent {action:'select'|'back', id?}
/// ```
final class DuoRailController: NSObject, WKScriptMessageHandler {
    static let handlerName = "jnmRail"
    private static let maxItems = 8

    private let model: DuoRailModel
    private let container = DuoRailContainerView()
    private let host: UIHostingController<DuoRailView>
    private weak var parent: UIViewController?
    private weak var webView: WKWebView?
    private let haptics = UIImpactFeedbackGenerator(style: .light)
    private var installed = false

    init(parent: UIViewController, webView: WKWebView) {
        self.parent = parent
        self.webView = webView
        let model = DuoRailModel()
        self.model = model
        self.host = UIHostingController(rootView: DuoRailView(model: model))
        super.init()

        model.onSelect = { [weak self] id in self?.select(id) }
        model.onBack = { [weak self] in self?.back() }
        container.interactiveRects = { [weak self] in self?.model.metrics.interactiveRects ?? [] }
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    // MARK: install

    func install() {
        guard !installed, let parent, let webView else { return }
        installed = true

        webView.configuration.userContentController.add(
            WeakScriptMessageHandler(self),
            name: Self.handlerName
        )

        host.view.backgroundColor = .clear
        host.view.isOpaque = false
        if #available(iOS 16.4, *) {
            host.safeAreaRegions = []
        }
        parent.addChild(host)
        container.backgroundColor = .clear
        container.isHidden = true
        container.addSubview(host.view)
        host.view.frame = container.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        parent.view.addSubview(container)
        host.didMove(toParent: parent)

        let center = NotificationCenter.default
        center.addObserver(
            self,
            selector: #selector(keyboardWillChange(_:)),
            name: UIResponder.keyboardWillChangeFrameNotification,
            object: nil
        )
        center.addObserver(
            self,
            selector: #selector(keyboardWillHide(_:)),
            name: UIResponder.keyboardWillHideNotification,
            object: nil
        )
        layout()
    }

    // MARK: layout

    /// Call from `viewDidLayoutSubviews` (fold / rotate / safe-area changes).
    func layout() {
        guard installed, let view = parent?.view else { return }
        let bounds = view.bounds
        if model.size != bounds.size { model.size = bounds.size }
        if model.safeArea != view.safeAreaInsets { model.safeArea = view.safeAreaInsets }

        let m = model.metrics
        container.frame = CGRect(
            x: bounds.width - m.nudge - m.containerWidth,
            y: 0,
            width: m.containerWidth,
            height: bounds.height
        )
        container.isHidden = !model.isShown
        view.bringSubviewToFront(container)

        // Publish native geometry independently of the web-requested visibility.
        let railSpace = bounds.width < DuoRailMetrics.unfoldedMinWidth || bounds.width > bounds.height
        webView?.evaluateJavaScript("""
            (() => {
                const root = document.documentElement;
                if (!root) return;
                if (\(model.isShown)) {
                    if (root.getAttribute('data-native-rail') !== 'true') root.setAttribute('data-native-rail', 'true');
                } else {
                    root.removeAttribute('data-native-rail');
                }
                const space = '\(railSpace)';
                if (root.getAttribute('data-duo-rail-space') !== space) root.setAttribute('data-duo-rail-space', space);
            })();
            """, completionHandler: nil)
    }

    // MARK: keyboard

    @objc private func keyboardWillChange(_ note: Notification) {
        guard let view = parent?.view,
              let end = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue
        else { return }
        let frame = view.convert(end, from: nil)
        let top: CGFloat? = frame.minY < view.bounds.height ? frame.minY : nil
        if model.keyboardTop != top {
            model.keyboardTop = top
            layout()
        }
    }

    @objc private func keyboardWillHide(_ note: Notification) {
        if model.keyboardTop != nil {
            model.keyboardTop = nil
            layout()
        }
    }

    // MARK: web → native

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == Self.handlerName,
              let body = message.body as? [String: Any],
              body["type"] as? String == "state"
        else { return }

        let visible = body["visible"] as? Bool ?? false
        let active = body["activeId"] as? String
        let showsBack = body["showBack"] as? Bool ?? false
        let items = Self.parseItems(body["items"])

        if let items, model.items != items { model.items = items }
        if let active, !active.isEmpty, model.activeId != active {
            model.activeId = active
        }
        if model.showsBack != showsBack { model.showsBack = showsBack }
        if model.isVisible != visible { model.isVisible = visible }
        layout()
    }

    private static func parseItems(_ raw: Any?) -> [DuoRailItem]? {
        guard let list = raw as? [[String: Any]], !list.isEmpty else { return nil }
        let items: [DuoRailItem] = list.prefix(maxItems).compactMap { entry in
            guard let id = entry["id"] as? String, !id.isEmpty, id.count <= 32 else { return nil }
            let label = (entry["label"] as? String)?
                .trimmingCharacters(in: .whitespacesAndNewlines) ?? id
            return DuoRailItem(id: id, label: String(label.prefix(32)))
        }
        return items.isEmpty ? nil : items
    }

    // MARK: native → web

    private func select(_ id: String) {
        if id != model.activeId, !UIAccessibility.isReduceMotionEnabled {
            haptics.impactOccurred()
        }
        // Optimistic; the web layer confirms with its next state message.
        model.activeId = id
        dispatch(["action": "select", "id": id])
    }

    private func back() {
        if !UIAccessibility.isReduceMotionEnabled { haptics.impactOccurred() }
        dispatch(["action": "back"])
    }

    private func dispatch(_ detail: [String: String]) {
        guard let data = try? JSONSerialization.data(withJSONObject: detail),
              let json = String(data: data, encoding: .utf8)
        else { return }
        webView?.evaluateJavaScript(
            "window.dispatchEvent(new CustomEvent('jnm:rail',{detail:\(json)}));",
            completionHandler: nil
        )
    }
}
