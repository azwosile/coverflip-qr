"""
CoverFlip-QR Independent End-to-End Browser & OpenCV Dual-Decoder Verification Suite.

Runs against a local temporary HTTP server bound to 127.0.0.1:<ephemeral_port> using
Playwright Chromium (DPR=2) and two independent OpenCV 5.0 QR decoders:
  - cv2.QRCodeDetector
  - cv2.QRCodeDetectorAruco

Coverage:
  1. Site health, zero-dependency offline gate (0 console.error, 0 pageerror,
     0 404/failed requests, 0 external origins) & responsive layout (1440x900, 390x844).
  2. Real rendered #stage-qr-frame screenshots -> OpenCV dual decoders across:
     - Default online preset with 127.0.0.1 localhost fallback notice & github.io URL
     - coverCols = 0 (A), 4 (B via #btn-flip-toggle), 5 (+1 B), 6 (+2 B), dead zone
     - All 3 profiles (v3-m-4col, v4-l-4col, v5-l-4col)
     - LAN preset (192.168.1.100:8080 + 127.0.0.1 rejection)
     - Offline text preset (COVERFLIP-QR | STATE: A/B + #preset-text-notice)
  3. Workshop custom pair validation, invalid input rejection, #btn-auto-pair fix,
     forceCrossBorderDark, 90/180/270 deg rotations -> Send to Stage -> OpenCV dual decoders.
  4. Optical purity in Light & Dark themes (#stage-qr-frame rgb(255,255,255), pure B&W
     canvas pixels), Hamming sphere redraw, codeword breakdown closure & X-Ray linkage,
     A4 fold-tab SVG validity (#print-card-preview & #print-sheet-mount) and getBBox()
     zero-overflow / zero-clipping verification.
  5. Dual landing pages /a/#<anchor> and /b/#<anchor>: HTTP 200, anchor rendering,
     XSS payload resistance (cold GET & dynamic hashchange), mobile zero-overflow.
  6. Canonical UI screenshot verification (writes PNGs only if COVERFLIP_SCREENSHOT_DIR
     is explicitly set to a path outside the repository).
  7. Dedicated regression gates:
     - Zero inline SVG <style> CSS cascade leak onto .mono HTML UI elements (fontSize >= 12px)
     - "1..3 死区" detent button (data-cover-detent="2") enters DEAD_ZONE on all 3 profiles
"""

from __future__ import annotations

import functools
import os
import re
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import cv2
import numpy as np
import pytest
from playwright.sync_api import Browser, Page, sync_playwright

REPO_ROOT = Path(__file__).resolve().parent.parent
DESKTOP_VIEWPORT = {"width": 1440, "height": 900}
MOBILE_VIEWPORT = {"width": 390, "height": 844}
EXPECTED_FALLBACK_A_PREFIX = "https://azwosile.github.io/coverflip-qr/a/#"
EXPECTED_FALLBACK_B_PREFIX = "https://azwosile.github.io/coverflip-qr/b/#"


class _QuietStaticHandler(SimpleHTTPRequestHandler):
    """Static file handler serving REPO_ROOT without noisy stderr logs."""

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        return


class PageHealthMonitor:
    """Collects runtime console errors, page errors, failed/4xx+ responses, and external requests."""

    def __init__(self, page: Page, allowed_host: str = "127.0.0.1") -> None:
        self.allowed_host = allowed_host
        self.console_errors: list[str] = []
        self.page_errors: list[str] = []
        self.failed_requests: list[tuple[str, Any]] = []
        self.bad_responses: list[tuple[int, str]] = []
        self.external_requests: list[str] = []
        self.responses: list[tuple[int, str]] = []

        page.on("console", self._on_console)
        page.on("pageerror", self._on_pageerror)
        page.on("requestfailed", self._on_requestfailed)
        page.on("response", self._on_response)
        page.on("request", self._on_request)

    def _on_console(self, msg: Any) -> None:
        if msg.type == "error":
            self.console_errors.append(msg.text)

    def _on_pageerror(self, err: Any) -> None:
        self.page_errors.append(str(err))

    def _on_requestfailed(self, req: Any) -> None:
        self.failed_requests.append((req.url, req.failure))

    def _on_response(self, resp: Any) -> None:
        self.responses.append((resp.status, resp.url))
        if resp.status >= 400:
            self.bad_responses.append((resp.status, resp.url))

    def _on_request(self, req: Any) -> None:
        url = req.url
        parsed = urlparse(url)
        if parsed.scheme in ("data", "blob", "about"):
            return
        if parsed.scheme not in ("http", "https") or parsed.hostname != self.allowed_host:
            self.external_requests.append(url)

    def assert_clean(self, context: str = "") -> None:
        prefix = f"[{context}] " if context else ""
        assert not self.console_errors, f"{prefix}console.error detected: {self.console_errors}"
        assert not self.page_errors, f"{prefix}pageerror detected: {self.page_errors}"
        assert not self.failed_requests, f"{prefix}failed requests detected: {self.failed_requests}"
        assert not self.bad_responses, f"{prefix}HTTP >= 400 responses detected: {self.bad_responses}"
        assert not self.external_requests, f"{prefix}external origin requests detected: {self.external_requests}"


# ---------------------------------------------------------------------------
# Fixtures: Temporary HTTP Server & Playwright Chromium (DPR=2)
# ---------------------------------------------------------------------------


@pytest.fixture(scope="session")
def local_server_url() -> str:
    """Start an ephemeral local HTTP server bound to 127.0.0.1 on an arbitrary free port."""
    handler = functools.partial(_QuietStaticHandler, directory=str(REPO_ROOT))
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


@pytest.fixture(scope="session")
def browser() -> Browser:
    """Launch a single Playwright Chromium instance for the test session."""
    with sync_playwright() as p:
        br = p.chromium.launch(headless=True)
        try:
            yield br
        finally:
            br.close()


# ---------------------------------------------------------------------------
# OpenCV 5.0 Independent Dual QR Decoders & Helpers
# ---------------------------------------------------------------------------


def decode_qr_dual(png_bytes: bytes) -> dict[str, str]:
    """Decode a QR PNG buffer independently via cv2.QRCodeDetector and cv2.QRCodeDetectorAruco."""
    arr = np.frombuffer(png_bytes, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    assert img is not None and img.size > 0, "Failed to decode screenshot PNG bytes into image"

    classic_detector = cv2.QRCodeDetector()
    classic_text, _, _ = classic_detector.detectAndDecode(img)

    aruco_detector = cv2.QRCodeDetectorAruco()
    aruco_text, _, _ = aruco_detector.detectAndDecode(img)

    return {
        "classic": classic_text or "",
        "aruco": aruco_text or "",
    }


def screenshot_stage_qr(page: Page, selector: str = "#stage-qr-frame") -> bytes:
    """Capture the real rendered DOM QR optical frame element."""
    locator = page.locator(selector)
    locator.scroll_into_view_if_needed()
    return locator.screenshot(type="png")


def assert_stage_dual_decode(
    page: Page,
    expected: str,
    label: str,
    selector: str = "#stage-qr-frame",
) -> dict[str, str]:
    """Capture real rendered stage QR and assert BOTH OpenCV decoders match expected payload."""
    png = screenshot_stage_qr(page, selector=selector)
    decoded = decode_qr_dual(png)
    assert decoded["classic"] == expected, (
        f"[{label}] cv2.QRCodeDetector mismatch: got {decoded['classic']!r}, expected {expected!r}"
    )
    assert decoded["aruco"] == expected, (
        f"[{label}] cv2.QRCodeDetectorAruco mismatch: got {decoded['aruco']!r}, expected {expected!r}"
    )
    return decoded


def assert_stage_dual_decode_dead_zone(
    page: Page,
    forbidden_a: str,
    forbidden_b: str,
    label: str,
    selector: str = "#stage-qr-frame",
) -> dict[str, str]:
    """Capture dead-zone stage QR and assert BOTH OpenCV decoders refuse to mis-decode A or B."""
    png = screenshot_stage_qr(page, selector=selector)
    decoded = decode_qr_dual(png)
    assert decoded["classic"] == "", (
        f"[{label}] cv2.QRCodeDetector unexpectedly decoded in dead zone: {decoded['classic']!r}"
    )
    assert decoded["aruco"] == "", (
        f"[{label}] cv2.QRCodeDetectorAruco unexpectedly decoded in dead zone: {decoded['aruco']!r}"
    )
    assert decoded["classic"] not in (forbidden_a, forbidden_b)
    assert decoded["aruco"] not in (forbidden_a, forbidden_b)
    return decoded


def open_app_page(
    browser: Browser,
    base_url: str,
    viewport: dict[str, int] = DESKTOP_VIEWPORT,
    color_scheme: str = "light",
) -> tuple[Any, Page, PageHealthMonitor]:
    """Open main app in a fresh DPR=2 context with health monitoring and wait for __bootReady."""
    ctx = browser.new_context(
        viewport=viewport,
        device_scale_factor=2,
        color_scheme=color_scheme,
    )
    page = ctx.new_page()
    monitor = PageHealthMonitor(page)
    resp = page.goto(f"{base_url}/", wait_until="networkidle")
    assert resp is not None and resp.status == 200, f"Root page status expected 200, got {resp.status if resp else None}"
    page.wait_for_function("() => window.__bootReady === true", timeout=10000)
    return ctx, page, monitor


def get_debug(page: Page) -> dict[str, Any]:
    return page.evaluate("() => window.__coverflipDebug")


def set_stage_cover_detent(page: Page, detent: int) -> None:
    btn = page.locator(f'#cover-detents [data-cover-detent="{detent}"]')
    btn.click()
    if detent != 2:
        page.wait_for_function(
            "(expected) => window.__coverflipDebug && window.__coverflipDebug.coverCols === expected",
            arg=detent,
            timeout=5000,
        )


def set_stage_cover_slider(page: Page, cols: int) -> None:
    slider = page.locator("#cover-slider")
    slider.fill(str(cols))
    slider.dispatch_event("input")
    page.wait_for_function(
        "(expected) => window.__coverflipDebug && window.__coverflipDebug.coverCols === expected",
        arg=cols,
        timeout=5000,
    )


def find_dead_zone_col(page: Page) -> int | None:
    """Scan coverCols 1..3 via #cover-slider to locate the solution's active DEAD_ZONE column."""
    for col in (2, 3, 1):
        set_stage_cover_slider(page, col)
        if get_debug(page)["evalState"]["state"] == "DEAD_ZONE":
            return col
    return None


def assert_canvas_strictly_pure_bw(page: Page, canvas_selector: str = "#stage-qr-canvas") -> dict[str, int]:
    """Inspect every pixel of a QR canvas via getImageData and assert strictly pure #000/#FFF."""
    stats = page.evaluate(
        """(sel) => {
            const canvas = document.querySelector(sel);
            if (!canvas) throw new Error('Canvas not found: ' + sel);
            const ctx = canvas.getContext('2d');
            const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const d = img.data;
            let black = 0, white = 0, other = 0;
            for (let i = 0; i < d.length; i += 4) {
                const r = d[i], g = d[i + 1], b = d[i + 2], a = d[i + 3];
                if (a === 255 && r === 0 && g === 0 && b === 0) {
                    black++;
                } else if (a === 255 && r === 255 && g === 255 && b === 255) {
                    white++;
                } else {
                    other++;
                }
            }
            return { width: canvas.width, height: canvas.height, black, white, other };
        }""",
        canvas_selector,
    )
    assert stats["black"] > 0 and stats["white"] > 0, f"Canvas {canvas_selector} missing B/W pixels: {stats}"
    assert stats["other"] == 0, f"Canvas {canvas_selector} has non-B&W anti-aliased/colored pixels: {stats}"
    return stats


def assert_zero_horizontal_overflow(page: Page, label: str) -> None:
    metrics = page.evaluate(
        """() => ({
            docScrollW: document.documentElement.scrollWidth,
            docClientW: document.documentElement.clientWidth,
            bodyScrollW: document.body.scrollWidth,
            innerW: window.innerWidth,
        })"""
    )
    assert metrics["docScrollW"] <= metrics["docClientW"], f"[{label}] Horizontal overflow on <html>: {metrics}"
    assert metrics["bodyScrollW"] <= metrics["innerW"], f"[{label}] Horizontal overflow on <body>: {metrics}"


# ---------------------------------------------------------------------------
# 1. Site Health, Zero-Dependency Offline Gate & Dual-Viewport Layout
# ---------------------------------------------------------------------------


def test_01_site_health_zero_deps_and_responsive_layout(browser: Browser, local_server_url: str) -> None:
    # Desktop 1440x900 (DPR=2)
    ctx_d, page_d, mon_d = open_app_page(browser, local_server_url, viewport=DESKTOP_VIEWPORT)
    try:
        assert page_d.evaluate("() => window.__bootReady === true")
        dbg = get_debug(page_d)
        assert dbg["bootReady"] is True
        assert dbg["solution"] is not None
        assert page_d.locator("#file-protocol-banner").is_hidden()
        assert_zero_horizontal_overflow(page_d, "desktop-1440x900")
        mon_d.assert_clean("desktop-1440x900")
    finally:
        ctx_d.close()

    # Mobile 390x844 (DPR=2)
    ctx_m, page_m, mon_m = open_app_page(browser, local_server_url, viewport=MOBILE_VIEWPORT)
    try:
        assert page_m.evaluate("() => window.__bootReady === true")
        assert_zero_horizontal_overflow(page_m, "mobile-390x844")
        mon_m.assert_clean("mobile-390x844")
    finally:
        ctx_m.close()


# ---------------------------------------------------------------------------
# 2. Hero Stage Rendered Frame -> OpenCV Dual Decoders (Online Fallback + All 3 Profiles + LAN + Text)
# ---------------------------------------------------------------------------


def test_02_stage_online_fallback_and_dual_decoder_states(browser: Browser, local_server_url: str) -> None:
    ctx, page, monitor = open_app_page(browser, local_server_url)
    try:
        # 127.0.0.1 must auto-show #localhost-fallback-notice and generate github.io URLs
        notice = page.locator("#localhost-fallback-notice")
        assert notice.is_visible(), "#localhost-fallback-notice must be visible on 127.0.0.1"

        dbg = get_debug(page)
        assert dbg["activePreset"] == "online"
        assert dbg["localhostFallback"] is True
        sol = dbg["solution"]
        url_a = sol["urlA"]
        url_b = sol["urlB"]
        assert sol["profileId"] == "v4-l-4col"
        assert url_a.startswith(EXPECTED_FALLBACK_A_PREFIX), f"Unexpected fallback urlA: {url_a}"
        assert url_b.startswith(EXPECTED_FALLBACK_B_PREFIX), f"Unexpected fallback urlB: {url_b}"
        assert "127.0.0.1" not in url_a and "127.0.0.1" not in url_b

        # coverCols = 0 -> exact urlA
        assert dbg["coverCols"] == 0
        assert dbg["evalState"]["state"] == "A"
        assert page.locator("#decode-output-text").inner_text() == url_a
        assert_stage_dual_decode(page, url_a, "online-v4L-cover0")

        # Click #btn-flip-toggle (coverCols = 4) -> exact urlB
        page.locator("#btn-flip-toggle").click()
        page.wait_for_function("() => window.__coverflipDebug.coverCols === 4", timeout=5000)
        dbg_b = get_debug(page)
        assert dbg_b["evalState"]["state"] == "B"
        assert page.locator("#decode-output-text").inner_text() == url_b
        assert_stage_dual_decode(page, url_b, "online-v4L-cover4")

        # Click detent 5 (+1 over-cover immunity) -> still exact urlB
        set_stage_cover_detent(page, 5)
        assert get_debug(page)["evalState"]["state"] == "B"
        assert_stage_dual_decode(page, url_b, "online-v4L-cover5")

        # Click detent 6 (+2 over-cover immunity) -> still exact urlB
        set_stage_cover_detent(page, 6)
        assert get_debug(page)["evalState"]["state"] == "B"
        assert_stage_dual_decode(page, url_b, "online-v4L-cover6")

        # Real transition dead zone in coverCols 1..3 -> neither urlA nor urlB
        dead_col = find_dead_zone_col(page)
        assert dead_col is not None, "Default online v4-l-4col solution must have a DEAD_ZONE column in 1..3"
        assert get_debug(page)["evalState"]["state"] == "DEAD_ZONE"
        assert_stage_dual_decode_dead_zone(page, url_a, url_b, f"online-v4L-cover{dead_col}-deadzone")

        # Flip toggle from dead zone jumps to 4, then toggling again restores 0 (A)
        page.locator("#btn-flip-toggle").click()
        assert get_debug(page)["coverCols"] == 4
        assert_stage_dual_decode(page, url_b, "online-v4L-reflip-cover4")
        page.locator("#btn-flip-toggle").click()
        assert get_debug(page)["coverCols"] == 0
        assert_stage_dual_decode(page, url_a, "online-v4L-restored-cover0")

        monitor.assert_clean("stage-online-fallback")
    finally:
        ctx.close()


def test_03_all_profiles_and_presets_dual_decoder(browser: Browser, local_server_url: str) -> None:
    ctx, page, monitor = open_app_page(browser, local_server_url)
    try:
        adv_details = page.locator("#stage-advanced-profile")

        def verify_current_profile_all_states(tag: str, profile_id: str) -> None:
            sol = get_debug(page)["solution"]
            url_a, url_b = sol["urlA"], sol["urlB"]

            set_stage_cover_detent(page, 0)
            assert_stage_dual_decode(page, url_a, f"{tag}-{profile_id}-cover0")

            page.locator("#btn-flip-toggle").click()
            page.wait_for_function("() => window.__coverflipDebug.coverCols === 4", timeout=5000)
            assert_stage_dual_decode(page, url_b, f"{tag}-{profile_id}-cover4")

            set_stage_cover_detent(page, 5)
            assert_stage_dual_decode(page, url_b, f"{tag}-{profile_id}-cover5")

            set_stage_cover_detent(page, 6)
            assert_stage_dual_decode(page, url_b, f"{tag}-{profile_id}-cover6")

            dead_col = find_dead_zone_col(page)
            assert dead_col is not None, (
                f"[{tag}-{profile_id}] Expected a DEAD_ZONE column in coverCols 1..3, none found"
            )
            assert get_debug(page)["evalState"]["state"] == "DEAD_ZONE"
            assert_stage_dual_decode_dead_zone(page, url_a, url_b, f"{tag}-{profile_id}-cover{dead_col}")

        # --- A. Online preset on v5-l-4col (via advanced disclosure) ---
        if not adv_details.evaluate("el => el.open"):
            adv_details.locator("summary").click()
        page.locator('[data-stage-profile="v5-l-4col"]').click()
        page.wait_for_function("() => window.__coverflipDebug.solution.profileId === 'v5-l-4col'", timeout=5000)
        sol_v5 = get_debug(page)["solution"]
        assert sol_v5["urlA"].startswith(EXPECTED_FALLBACK_A_PREFIX)
        assert sol_v5["urlB"].startswith(EXPECTED_FALLBACK_B_PREFIX)
        verify_current_profile_all_states("online", "v5-l-4col")

        # --- B. LAN preset (192.168.1.100:8080, auto v3-m-4col) ---
        page.locator('#preset-selector [data-preset="lan"]').click()
        page.wait_for_function("() => window.__coverflipDebug.activePreset === 'lan'", timeout=5000)
        assert page.locator("#preset-lan-panel").is_visible()
        assert page.locator("#localhost-fallback-notice").is_hidden()
        assert page.locator("#lan-ip-input").input_value() == "192.168.1.100"
        assert page.locator("#lan-port-input").input_value() == "8080"

        sol_lan = get_debug(page)["solution"]
        assert sol_lan["profileId"] == "v3-m-4col"
        assert sol_lan["urlA"].startswith("http://192.168.1.100:8080/a/#")
        assert sol_lan["urlB"].startswith("http://192.168.1.100:8080/b/#")
        verify_current_profile_all_states("lan", "v3-m-4col")

        # Verify LAN rejects loopback 127.0.0.1
        page.locator("#lan-ip-input").fill("127.0.0.1")
        page.locator("#btn-apply-lan").click()
        assert "127.0.0.1" not in get_debug(page)["solution"]["urlA"]
        assert get_debug(page)["solution"]["urlA"].startswith("http://192.168.1.100:8080/a/#")
        page.locator("#lan-ip-input").fill("192.168.1.100")

        # --- C. Offline Text preset (COVERFLIP-QR | STATE: A / B + #preset-text-notice) ---
        page.locator('#preset-selector [data-preset="text"]').click()
        page.wait_for_function("() => window.__coverflipDebug.activePreset === 'text'", timeout=5000)
        assert page.locator("#preset-text-notice").is_visible(), "#preset-text-notice must be visible in text preset"
        assert page.locator("#preset-lan-panel").is_hidden()

        # Verify ALL 3 profiles on text preset with OpenCV dual decoders
        for profile_id in ("v3-m-4col", "v4-l-4col", "v5-l-4col"):
            if profile_id == "v5-l-4col" and not adv_details.evaluate("el => el.open"):
                adv_details.locator("summary").click()
            page.locator(f'[data-stage-profile="{profile_id}"]').click()
            page.wait_for_function(
                "(pid) => window.__coverflipDebug.solution.profileId === pid",
                arg=profile_id,
                timeout=5000,
            )
            sol_t = get_debug(page)["solution"]
            assert sol_t["urlA"].startswith("COVERFLIP-QR | STATE: A | #")
            assert sol_t["urlB"].startswith("COVERFLIP-QR | STATE: B | #")
            verify_current_profile_all_states("text", profile_id)

        monitor.assert_clean("all-profiles-and-presets")
    finally:
        ctx.close()


# ---------------------------------------------------------------------------
# 3. Workshop Validation, Auto-Pair, forceCrossBorderDark, 90/180/270 Rotations -> Stage Dual Decode
# ---------------------------------------------------------------------------


def test_04_workshop_validation_autopair_crossborder_and_rotations(
    browser: Browser,
    local_server_url: str,
) -> None:
    ctx, page, monitor = open_app_page(browser, local_server_url)
    try:
        workshop = page.locator("#workshop")
        workshop.scroll_into_view_if_needed()

        prefix_a = page.locator("#workshop-prefix-a")
        prefix_b = page.locator("#workshop-prefix-b")
        val_box = page.locator("#workshop-validation-box")
        btn_send = page.locator("#btn-send-to-stage")
        btn_auto = page.locator("#btn-auto-pair")

        # 1. Invalid input interception: unequal lengths
        prefix_a.fill("https://cf.test/alpha/#")
        prefix_b.fill("https://cf.test/beta/#")
        assert val_box.get_attribute("data-status") == "error"
        assert btn_send.is_disabled()

        # 2. Invalid input interception: equal length but >1 byte diff
        prefix_a.fill("https://cf.test/aa/#")
        prefix_b.fill("https://cf.test/zz/#")
        assert val_box.get_attribute("data-status") == "error"
        assert btn_send.is_disabled()

        # 3. #btn-auto-pair one-click fix
        btn_auto.click()
        assert val_box.get_attribute("data-status") in ("valid", "warning")
        assert btn_send.is_enabled()
        fixed_a = prefix_a.input_value()
        fixed_b = prefix_b.input_value()
        assert len(fixed_a) == len(fixed_b)
        assert fixed_a != fixed_b

        # 4. Custom short URL pair + forceCrossBorderDark + 90 / 180 / 270 deg rotations -> Stage
        prefix_a.fill("https://cf.test/a/#")
        prefix_b.fill("https://cf.test/b/#")
        page.locator('#workshop-profile-group label.radio-seg-item:has(input[value="v3-m-4col"])').click()

        cross_cb = page.locator("#workshop-force-cross-border")
        if not cross_cb.is_checked():
            page.locator('label[for="workshop-force-cross-border"]').click()
        assert cross_cb.is_checked()

        for rot in (90, 180, 270):
            workshop.scroll_into_view_if_needed()
            page.locator(
                f'#workshop-rotation-group label.radio-seg-item:has(input[value="{rot}"])'
            ).click()
            assert val_box.get_attribute("data-status") in ("valid", "warning")
            assert btn_send.is_enabled()

            expected_a = page.locator("#ws-final-url-a").inner_text()
            expected_b = page.locator("#ws-final-url-b").inner_text()
            assert expected_a.startswith("https://cf.test/a/#")
            assert expected_b.startswith("https://cf.test/b/#")

            btn_send.click()
            page.wait_for_function(
                "(r) => window.__coverflipDebug.solution.rotation === r && window.__coverflipDebug.coverCols === 0",
                arg=rot,
                timeout=5000,
            )

            dbg = get_debug(page)
            sol = dbg["solution"]
            assert sol["rotation"] == rot
            assert sol["urlA"] == expected_a
            assert sol["urlB"] == expected_b
            assert sol["metrics"]["forceCrossBorderDark"] is True
            assert sol["metrics"]["crossBorderDarkSatisfied"] is True

            # Real screen render -> OpenCV dual decoders for A (0), B (4), and +1/+2 over-cover (5, 6)
            assert_stage_dual_decode(page, expected_a, f"workshop-rot{rot}-cover0")
            page.locator("#btn-flip-toggle").click()
            page.wait_for_function("() => window.__coverflipDebug.coverCols === 4", timeout=5000)
            assert_stage_dual_decode(page, expected_b, f"workshop-rot{rot}-cover4")
            set_stage_cover_detent(page, 5)
            assert_stage_dual_decode(page, expected_b, f"workshop-rot{rot}-cover5")
            set_stage_cover_detent(page, 6)
            assert_stage_dual_decode(page, expected_b, f"workshop-rot{rot}-cover6")

        monitor.assert_clean("workshop-rotations-and-stage")
    finally:
        ctx.close()


# ---------------------------------------------------------------------------
# 4. Optical Purity, Themes, Hamming Sphere, Codeword X-Ray & A4 Fold-Tab Card
# ---------------------------------------------------------------------------


def _assert_optical_frame_purity(page: Page, theme_label: str) -> None:
    styles = page.evaluate(
        """() => {
            const el = document.getElementById('stage-qr-frame');
            const cs = getComputedStyle(el);
            return {
                bg: cs.backgroundColor,
                shadow: cs.boxShadow,
                filter: cs.filter,
                backdrop: cs.backdropFilter || 'none',
            };
        }"""
    )
    assert styles["bg"] == "rgb(255, 255, 255)", f"[{theme_label}] #stage-qr-frame bg not pure white: {styles}"
    assert styles["shadow"] == "none", f"[{theme_label}] #stage-qr-frame must have no box-shadow: {styles}"
    assert styles["filter"] == "none", f"[{theme_label}] #stage-qr-frame must have no filter: {styles}"
    assert styles["backdrop"] in ("none", ""), f"[{theme_label}] #stage-qr-frame must have no backdrop-filter: {styles}"


def _sample_hamming_bg_pixel(page: Page) -> tuple[int, int, int]:
    rgb = page.evaluate(
        """() => {
            const c = document.getElementById('hamming-sphere-canvas');
            const ctx = c.getContext('2d');
            const d = ctx.getImageData(2, 2, 1, 1).data;
            return [d[0], d[1], d[2]];
        }"""
    )
    return (int(rgb[0]), int(rgb[1]), int(rgb[2]))


def _assert_a4_svg_bbox_clean(page: Page, label: str) -> None:
    meta = page.evaluate(
        """() => {
            const prevSvg = document.querySelector('#print-card-preview > svg');
            const mountSvg = document.querySelector('#print-sheet-mount > svg');
            return {
                hasPrev: Boolean(prevSvg && prevSvg.tagName.toLowerCase() === 'svg'),
                hasMount: Boolean(mountSvg && mountSvg.tagName.toLowerCase() === 'svg'),
                prevViewBox: prevSvg ? prevSvg.getAttribute('viewBox') : null,
                mountViewBox: mountSvg ? mountSvg.getAttribute('viewBox') : null,
                prevMarkupLen: prevSvg ? prevSvg.outerHTML.length : 0,
                mountMarkupLen: mountSvg ? mountSvg.outerHTML.length : 0,
            };
        }"""
    )
    assert meta["hasPrev"] and meta["hasMount"], f"[{label}] Missing A4 SVG in preview or mount: {meta}"
    assert meta["prevViewBox"] == "0 0 210 297", f"[{label}] Unexpected preview viewBox: {meta}"
    assert meta["mountViewBox"] == "0 0 210 297", f"[{label}] Unexpected print mount viewBox: {meta}"
    assert meta["prevMarkupLen"] == meta["mountMarkupLen"], f"[{label}] Preview and print mount SVG out of sync"

    geom = page.evaluate(
        """() => {
            const svg = document.querySelector('#print-card-preview > svg');
            const crease = svg.querySelector('line[data-layer="fold-crease"]');
            const qz = svg.querySelector('rect[data-layer="quiet-zone"]');
            const footerRect = svg.querySelector('g[data-layer="card-footer"] > rect');
            const foldTexts = Array.from(svg.querySelectorAll('g[data-layer="fold-instructions"] text'));
            const footerTexts = Array.from(svg.querySelectorAll('g[data-layer="card-footer"] text'));
            const tickElems = Array.from(svg.querySelectorAll('g[data-layer="outer-alignment-ticks"] text'));

            const box = (el) => {
                const b = el.getBBox();
                return {
                    text: (el.textContent || '').trim(),
                    x: b.x,
                    y: b.y,
                    w: b.width,
                    h: b.height,
                    right: b.x + b.width,
                    bottom: b.y + b.height,
                };
            };

            return {
                hingeX: parseFloat(crease.getAttribute('x1')),
                tabTopY: parseFloat(crease.getAttribute('y1')),
                tabBotY: parseFloat(crease.getAttribute('y2')),
                qz: {
                    x: parseFloat(qz.getAttribute('x')),
                    y: parseFloat(qz.getAttribute('y')),
                    right: parseFloat(qz.getAttribute('x')) + parseFloat(qz.getAttribute('width')),
                    bottom: parseFloat(qz.getAttribute('y')) + parseFloat(qz.getAttribute('height')),
                },
                footerBox: {
                    x: parseFloat(footerRect.getAttribute('x')),
                    y: parseFloat(footerRect.getAttribute('y')),
                    right: parseFloat(footerRect.getAttribute('x')) + parseFloat(footerRect.getAttribute('width')),
                    bottom: parseFloat(footerRect.getAttribute('y')) + parseFloat(footerRect.getAttribute('height')),
                },
                foldTexts: foldTexts.map(box),
                footerTexts: footerTexts.map(box),
                tickTexts: tickElems.map(box),
            };
        }"""
    )

    hinge_x = geom["hingeX"]
    tab_top = geom["tabTopY"]
    tab_bot = geom["tabBotY"]
    qz = geom["qz"]
    fbox = geom["footerBox"]

    assert len(geom["foldTexts"]) >= 3, f"[{label}] Expected fold instruction texts"
    for ft in geom["foldTexts"]:
        assert ft["x"] >= 16.0, f"[{label}] Fold text overflows left page margin (<16mm): {ft}"
        assert ft["right"] <= hinge_x - 1.0, (
            f"[{label}] Fold text intrudes into hinge/quiet-zone (hingeX={hinge_x}): {ft}"
        )
        assert ft["y"] >= 0 and ft["bottom"] <= 297.0, f"[{label}] Fold text outside A4 vertically: {ft}"
        overlaps_tab_y = ft["bottom"] > tab_top + 0.1 and ft["y"] < tab_bot - 0.1
        assert not overlaps_tab_y, f"[{label}] Fold text overlaps blank fold-tab interior [{tab_top}, {tab_bot}]: {ft}"

    assert len(geom["footerTexts"]) >= 8, f"[{label}] Expected footer texts"
    prev_bottom = None
    for idx, ft in enumerate(geom["footerTexts"]):
        assert ft["x"] >= fbox["x"] + 1.0, f"[{label}] Footer text clips left border: {ft} vs {fbox}"
        assert ft["right"] <= fbox["right"] - 1.0, f"[{label}] Footer text overflows right border: {ft} vs {fbox}"
        assert ft["y"] >= fbox["y"] + 1.0, f"[{label}] Footer text clips top border: {ft} vs {fbox}"
        assert ft["bottom"] <= fbox["bottom"] - 1.0, f"[{label}] Footer text overflows bottom border: {ft} vs {fbox}"
        if prev_bottom is not None:
            assert ft["y"] >= prev_bottom - 0.25, (
                f"[{label}] Footer text #{idx} overlaps previous line (prev_bottom={prev_bottom}): {ft}"
            )
        prev_bottom = ft["bottom"]

    for tt in geom["tickTexts"]:
        assert tt["x"] >= 0 and tt["right"] <= 210.0, f"[{label}] Outer tick text overflows page X: {tt}"
        assert tt["y"] >= 0 and tt["bottom"] <= 297.0, f"[{label}] Outer tick text overflows page Y: {tt}"
        in_qz = (
            tt["right"] > qz["x"] + 0.1
            and tt["x"] < qz["right"] - 0.1
            and tt["bottom"] > qz["y"] + 0.1
            and tt["y"] < qz["bottom"] - 0.1
        )
        assert not in_qz, f"[{label}] Outer tick text intrudes into quiet-zone {qz}: {tt}"


def test_05_optical_purity_themes_hamming_xray_and_a4_fold_card(
    browser: Browser,
    local_server_url: str,
) -> None:
    ctx, page, monitor = open_app_page(browser, local_server_url)
    try:
        # 1. Light theme optical purity + pure B&W pixels (both A and B states)
        assert page.evaluate("() => document.documentElement.dataset.theme") == "light"
        _assert_optical_frame_purity(page, "light-A")
        assert_canvas_strictly_pure_bw(page, "#stage-qr-canvas")
        light_hamming_bg = _sample_hamming_bg_pixel(page)

        page.locator("#btn-flip-toggle").click()
        assert_canvas_strictly_pure_bw(page, "#stage-qr-canvas")
        page.locator("#btn-flip-toggle").click()

        # 2. Dark theme optical purity + pure B&W pixels + Hamming canvas redraw
        page.locator("#btn-theme-toggle").click()
        assert page.evaluate("() => document.documentElement.dataset.theme") == "dark"
        assert page.locator("#btn-theme-toggle").get_attribute("aria-pressed") == "true"
        _assert_optical_frame_purity(page, "dark-A")
        assert_canvas_strictly_pure_bw(page, "#stage-qr-canvas")
        dark_hamming_bg = _sample_hamming_bg_pixel(page)
        assert dark_hamming_bg != light_hamming_bg, (
            f"Hamming canvas did not redraw on theme switch: light={light_hamming_bg}, dark={dark_hamming_bg}"
        )
        assert sum(dark_hamming_bg) < sum(light_hamming_bg), (
            f"Dark theme Hamming bg should be darker than light: dark={dark_hamming_bg}, light={light_hamming_bg}"
        )

        # Restore light theme
        page.locator("#btn-theme-toggle").click()
        assert page.evaluate("() => document.documentElement.dataset.theme") == "light"

        # 3. Codeword breakdown sum closure & X-Ray linkage
        dbg = get_debug(page)
        cw = dbg["solution"]["codewordCounts"]
        assert cw["shared"] + cw["groupA"] + cw["groupB"] + cw["trigger"] == cw["total"]

        def parse_bytes(sel: str) -> int:
            txt = page.locator(sel).inner_text().strip()
            m = re.search(r"(\d+)\s*B", txt)
            assert m, f"Cannot parse byte count from {sel}: {txt!r}"
            return int(m.group(1))

        dom_shared = parse_bytes("#cw-count-shared")
        dom_a = parse_bytes("#cw-count-groupA")
        dom_b = parse_bytes("#cw-count-groupB")
        dom_trigger = parse_bytes("#cw-count-trigger")
        assert (dom_shared, dom_a, dom_b, dom_trigger) == (
            cw["shared"],
            cw["groupA"],
            cw["groupB"],
            cw["trigger"],
        )
        assert dom_shared + dom_a + dom_b + dom_trigger == cw["total"]
        assert f"{cw['total']} / {cw['total']} B" in page.locator("#cw-count-total").inner_text()

        # Before click: X-Ray off & warning bar hidden
        assert not page.locator("#toggle-xray").is_checked()
        assert page.locator("#xray-warning-bar").is_hidden()

        # Click codeword row -> auto-enables X-Ray & shows #xray-warning-bar
        trigger_row = page.locator('#codeword-breakdown .cw-row[data-cw-role="trigger"]')
        trigger_row.scroll_into_view_if_needed()
        trigger_row.click()
        assert trigger_row.get_attribute("aria-pressed") == "true"
        assert page.locator("#toggle-xray").is_checked()
        assert page.locator("#stage-optical-platen").get_attribute("data-xray") == "true"
        assert page.locator("#xray-warning-bar").is_visible()
        assert page.locator("#btn-clear-cw-highlight").is_visible()

        xray_other = page.evaluate(
            """() => {
                const c = document.getElementById('stage-qr-canvas');
                const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
                let other = 0;
                for (let i = 0; i < d.length; i += 4) {
                    const isB = d[i] === 0 && d[i+1] === 0 && d[i+2] === 0 && d[i+3] === 255;
                    const isW = d[i] === 255 && d[i+1] === 255 && d[i+2] === 255 && d[i+3] === 255;
                    if (!isB && !isW) other++;
                }
                return other;
            }"""
        )
        assert xray_other > 0, "X-Ray overlay did not render colored modules on #stage-qr-canvas"

        # Clear highlight & disable X-Ray -> restores strict pure B&W
        page.locator("#btn-clear-cw-highlight").click()
        assert trigger_row.get_attribute("aria-pressed") == "false"
        page.locator('label[for="toggle-xray"]').click()
        assert not page.locator("#toggle-xray").is_checked()
        assert page.locator("#xray-warning-bar").is_hidden()
        assert_canvas_strictly_pure_bw(page, "#stage-qr-canvas")

        # 4. A4 fold-tab card SVG validity & getBBox() zero overflow / zero clipping
        page.locator("#print-studio").scroll_into_view_if_needed()
        slider = page.locator("#print-size-slider")
        for size_mm in (80, 90, 100):
            slider.fill(str(size_mm))
            slider.dispatch_event("input")
            assert page.locator("#print-size-readout").inner_text().strip() == f"{size_mm} mm"
            _assert_a4_svg_bbox_clean(page, f"A4-v4L-{size_mm}mm")

        # Also test long v5-l-4col URL wrapping inside A4 footer
        adv_details = page.locator("#stage-advanced-profile")
        if not adv_details.evaluate("el => el.open"):
            adv_details.locator("summary").click()
        page.locator('[data-stage-profile="v5-l-4col"]').click()
        page.wait_for_function("() => window.__coverflipDebug.solution.profileId === 'v5-l-4col'", timeout=5000)
        page.locator("#print-studio").scroll_into_view_if_needed()
        _assert_a4_svg_bbox_clean(page, "A4-v5L-100mm")

        monitor.assert_clean("optical-themes-hamming-a4")
    finally:
        ctx.close()


# ---------------------------------------------------------------------------
# 5. Dual Landing Pages /a/ and /b/ (HTTP 200, Anchor, XSS Defense, Mobile Zero-Overflow)
# ---------------------------------------------------------------------------


def test_06_landing_pages_a_b_and_xss_defense(browser: Browser, local_server_url: str) -> None:
    ctx_main, page_main, mon_main = open_app_page(browser, local_server_url)
    try:
        real_anchor = get_debug(page_main)["solution"]["anchor"]
        assert isinstance(real_anchor, str) and len(real_anchor) >= 8
        mon_main.assert_clean("landing-fetch-anchor")
    finally:
        ctx_main.close()

    xss_payload = '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>'

    for channel, expected_state, expected_meta_prefix in (
        ("a", "A", "ANCHOR"),
        ("b", "B", "FLIP KEY"),
    ):
        # 1. Real anchor visit on mobile 390x844 (DPR=2)
        ctx = browser.new_context(viewport=MOBILE_VIEWPORT, device_scale_factor=2, color_scheme="light")
        page = ctx.new_page()
        monitor = PageHealthMonitor(page)
        try:
            resp = page.goto(f"{local_server_url}/{channel}/#{real_anchor}", wait_until="networkidle")
            assert resp is not None and resp.status == 200, f"/{channel}/ expected HTTP 200, got {resp}"
            assert resp.request.redirected_from is None, f"/{channel}/ should not redirect (would risk losing hash)"
            assert page.evaluate("() => document.documentElement.dataset.state") == expected_state

            key_el = page.locator("#anchor-key")
            assert key_el.inner_text() == real_anchor
            assert "empty" not in (key_el.get_attribute("class") or "").split()
            meta_txt = page.locator("#anchor-meta").inner_text()
            assert expected_meta_prefix in meta_txt and f"{len(real_anchor)} B" in meta_txt
            assert page.locator("a.btn").get_attribute("href") == "../"
            assert_zero_horizontal_overflow(page, f"landing-{channel}-mobile")

            # Dynamic hashchange with raw unencoded HTML/XSS tags
            page.evaluate("(payload) => { window.location.hash = payload; }", xss_payload)
            page.wait_for_timeout(50)
            assert page.evaluate("() => typeof window.__xss === 'undefined'")
            assert page.evaluate("() => document.getElementById('anchor-key').children.length") == 0
            assert page.locator("main img").count() == 0
            assert page.locator("main script").count() == 0
            assert_zero_horizontal_overflow(page, f"landing-{channel}-hashchange-xss")

            # Cold HTTP GET navigation with XSS hash payload (from fresh blank page)
            page.goto("about:blank")
            resp_xss = page.goto(f"{local_server_url}/{channel}/#{xss_payload}", wait_until="networkidle")
            assert resp_xss is not None and resp_xss.status == 200
            assert page.evaluate("() => typeof window.__xss === 'undefined'")
            assert page.evaluate("() => document.getElementById('anchor-key').children.length") == 0
            assert page.locator("main img").count() == 0
            assert page.locator("main script").count() == 0
            assert_zero_horizontal_overflow(page, f"landing-{channel}-cold-xss-mobile")

            monitor.assert_clean(f"landing-{channel}")
        finally:
            ctx.close()


# ---------------------------------------------------------------------------
# 6. Canonical UI Screenshots (Optional Disk Export Strictly Outside Repo)
# ---------------------------------------------------------------------------


def test_07_canonical_ui_screenshots(browser: Browser, local_server_url: str) -> None:
    """Verify full-window rendering in 4 canonical views; save PNGs only if COVERFLIP_SCREENSHOT_DIR is set."""
    out_dir_env = os.environ.get("COVERFLIP_SCREENSHOT_DIR", "").strip()
    out_dir: Path | None = None
    if out_dir_env:
        candidate = Path(out_dir_env).resolve()
        try:
            candidate.relative_to(REPO_ROOT.resolve())
        except ValueError:
            out_dir = candidate
            out_dir.mkdir(parents=True, exist_ok=True)
        else:
            pytest.fail(f"Refusing to write screenshots inside repository: {candidate}")

    def _capture(page: Page, filename: str, expected_w: int, expected_h: int) -> None:
        page.evaluate("() => window.scrollTo(0, 0)")
        page.wait_for_timeout(120)
        png_bytes = page.screenshot(type="png", full_page=False)
        arr = np.frombuffer(png_bytes, dtype=np.uint8)
        img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        assert img is not None
        h, w = img.shape[:2]
        assert (w, h) == (expected_w, expected_h), f"{filename}: expected {(expected_w, expected_h)}, got {(w, h)}"
        if out_dir is not None:
            (out_dir / filename).write_bytes(png_bytes)

    ctx_d, page_d, mon_d = open_app_page(browser, local_server_url, viewport=DESKTOP_VIEWPORT, color_scheme="light")
    try:
        assert get_debug(page_d)["coverCols"] == 0
        _capture(page_d, "stage-light-state-a.png", 2880, 1800)

        page_d.locator("#btn-flip-toggle").click()
        page_d.wait_for_function("() => window.__coverflipDebug.coverCols === 4", timeout=5000)
        _capture(page_d, "stage-light-state-b.png", 2880, 1800)

        page_d.locator("#btn-flip-toggle").click()
        page_d.wait_for_function("() => window.__coverflipDebug.coverCols === 0", timeout=5000)
        page_d.locator("#btn-theme-toggle").click()
        assert page_d.evaluate("() => document.documentElement.dataset.theme") == "dark"
        _capture(page_d, "stage-dark-theme.png", 2880, 1800)

        mon_d.assert_clean("screenshots-desktop")
    finally:
        ctx_d.close()

    ctx_m, page_m, mon_m = open_app_page(browser, local_server_url, viewport=MOBILE_VIEWPORT, color_scheme="light")
    try:
        _capture(page_m, "stage-mobile-390x844.png", 780, 1688)
        mon_m.assert_clean("screenshots-mobile")
    finally:
        ctx_m.close()


# ---------------------------------------------------------------------------
# 7. Regression Audit Gates (Real Defects Surfaced by Independent E2E Audit)
# ---------------------------------------------------------------------------


def test_08_no_svg_css_cascade_leak_to_mono_ui(browser: Browser, local_server_url: str) -> None:
    """Inline A4 SVG <style> rules (e.g. `.mono { font: 500 2.9px }`) must NOT leak onto page HTML."""
    ctx, page, monitor = open_app_page(browser, local_server_url)
    try:
        mono_ids = [
            "decode-output-text",
            "decode-anchor-value",
            "lan-ip-input",
            "lan-port-input",
            "workshop-prefix-a",
            "workshop-prefix-b",
            "workshop-anchor-len",
            "ws-final-url-a",
            "ws-final-url-b",
        ]
        results = page.evaluate(
            """(ids) => ids.map((id) => {
                const el = document.getElementById(id);
                return {
                    id,
                    fontSizePx: el ? parseFloat(getComputedStyle(el).fontSize) : null,
                };
            })""",
            mono_ids,
        )
        broken = [r for r in results if r["fontSizePx"] is None or r["fontSizePx"] < 12.0]
        assert not broken, (
            "Inline A4 SVG <style> `.mono { font: 500 2.9px }` leaked into global CSS cascade, "
            f"crushing UI readability (<12px): {broken}"
        )
        monitor.assert_clean("css-cascade-gate")
    finally:
        ctx.close()


def test_09_dead_zone_detent_button_enters_dead_zone_all_profiles(
    browser: Browser,
    local_server_url: str,
) -> None:
    """Clicking the '1..3 死区' detent button ([data-cover-detent='2']) must land in DEAD_ZONE on every preset/profile."""
    ctx, page, monitor = open_app_page(browser, local_server_url)
    try:
        adv_details = page.locator("#stage-advanced-profile")
        failures: list[str] = []

        def check_detent(label: str) -> None:
            page.locator('#cover-detents [data-cover-detent="2"]').click()
            dbg = get_debug(page)
            ev = dbg["evalState"]
            decoded = decode_qr_dual(screenshot_stage_qr(page))
            if ev["state"] != "DEAD_ZONE" or decoded["classic"] != "" or decoded["aruco"] != "":
                actual_dead = find_dead_zone_col(page)
                failures.append(
                    f"{label}: clicked [data-cover-detent='2'] -> coverCols={ev['coverCols']}, "
                    f"state={ev['state']} (dA={ev['dA']}, dB={ev['dB']}), "
                    f"OpenCV classic={decoded['classic']!r}, aruco={decoded['aruco']!r} "
                    f"(true DEAD_ZONE col is {actual_dead})"
                )

        # 1. Default online preset (v4-l-4col)
        check_detent("online/v4-l-4col")

        # 2. LAN preset (v3-m-4col)
        page.locator('#preset-selector [data-preset="lan"]').click()
        page.wait_for_function("() => window.__coverflipDebug.activePreset === 'lan'", timeout=5000)
        check_detent("lan/v3-m-4col")

        # 3. Text preset across all 3 profiles
        page.locator('#preset-selector [data-preset="text"]').click()
        page.wait_for_function("() => window.__coverflipDebug.activePreset === 'text'", timeout=5000)
        for profile_id in ("v3-m-4col", "v4-l-4col", "v5-l-4col"):
            if profile_id == "v5-l-4col" and not adv_details.evaluate("el => el.open"):
                adv_details.locator("summary").click()
            page.locator(f'[data-stage-profile="{profile_id}"]').click()
            page.wait_for_function(
                "(pid) => window.__coverflipDebug.solution.profileId === pid",
                arg=profile_id,
                timeout=5000,
            )
            check_detent(f"text/{profile_id}")

        assert not failures, (
            "Clicking '1..3 死区' detent button failed to enter DEAD_ZONE:\n  "
            + "\n  ".join(failures)
        )
        monitor.assert_clean("dead-zone-detent-gate")
    finally:
        ctx.close()
