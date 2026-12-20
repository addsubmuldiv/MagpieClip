import XCTest

final class SettingsUITests: XCTestCase {
    @MainActor
    func testSyncPageAndCaptureBar() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        let settings = app.buttons["设置"]
        XCTAssertTrue(settings.waitForExistence(timeout: 20))
        settings.tap()
        let connect = app.buttons["连接 NAS 同步"]
        guard connect.waitForExistence(timeout: 6) else {
            if app.buttons.matching(NSPredicate(format: "label CONTAINS '个人库同步'")).firstMatch.exists {
                throw XCTSkip("保留已有连接")
            }
            XCTFail("缺少 NAS 入口")
            return
        }
        connect.tap()
        let lookup = app.buttons["查找 NAS"]
        XCTAssertTrue(lookup.waitForExistence(timeout: 6))
        XCTAssertFalse(lookup.isEnabled)
        let address = app.textFields.firstMatch
        address.tap()
        address.typeText("192.0.2.10")
        // 仅验证键盘弹出时能看到按钮。无需访问网络。
        XCTAssertTrue(lookup.isEnabled && lookup.isHittable)
        XCTAssertTrue(settings.isHittable)
        settings.tap()
        app.buttons["返回知识库"].tap()
        XCTAssertTrue(app.buttons["记录"].waitForExistence(timeout: 6))
        app.swipeUp()
        XCTAssertEqual(app.buttons["记录"].frame.midX, app.frame.midX, accuracy: 2)
        XCTAssertTrue(app.buttons["记录"].isHittable)
    }

    @MainActor
    func testLocalPreferences() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        let settings = app.buttons["设置"]
        XCTAssertTrue(settings.waitForExistence(timeout: 15))
        settings.tap()
        let preview = app.switches["列表内容预览"]
        let smart = app.switches["默认智能搜索"]
        let online = app.switches["使用在线 AI"]
        XCTAssertTrue(preview.waitForExistence(timeout: 5))
        // WKWebView 的静态文本可能通过 value 或 label 暴露，版本号本身仍需完整匹配。
        let pattern = #"^\s*(MagpieClip\s*)?[0-9]+[.][0-9]+[.][0-9]+\s*$"#
        let version = app.staticTexts.matching(NSPredicate(format: "label MATCHES %@ OR value MATCHES %@", pattern, pattern)).firstMatch
        XCTAssertTrue(version.waitForExistence(timeout: 5), app.staticTexts.debugDescription)
        let screen = XCTAttachment(screenshot: app.screenshot())
        screen.name = "设置"
        screen.lifetime = .keepAlways
        add(screen)
        let original = [preview, smart, online].map { $0.value as? String }
        let previousTheme = ["跟随系统", "浅色", "深色"].first { app.switches[$0].value as? String == "1" }
        XCTAssertNotNil(previousTheme)
        let nextTheme = previousTheme == "深色" ? "浅色" : "深色"
        app.switches[nextTheme].tap()
        for item in [preview, smart, online] { item.tap() }
        app.terminate()
        app.launch()
        XCTAssertTrue(settings.waitForExistence(timeout: 15))
        app.buttons["筛选"].tap()
        let expected = original[1] == "1" ? "仅查关键词" : "智能搜索"
        XCTAssertTrue(app.switches[expected].waitForExistence(timeout: 5))
        app.buttons["取消"].tap()
        settings.tap()
        XCTAssertTrue(preview.waitForExistence(timeout: 5))
        XCTAssertEqual(app.switches[nextTheme].value as? String, "1")
        for (i, item) in [preview, smart, online].enumerated() {
            XCTAssertEqual(item.value as? String, original[i] == "1" ? "0" : "1")
            item.tap()
        }
        app.switches[try XCTUnwrap(previousTheme)].tap()
        app.buttons["AI 设置"].tap()
        XCTAssertTrue(app.buttons["取消"].waitForExistence(timeout: 5))
        app.buttons["取消"].tap()
        app.buttons["返回知识库"].tap()
        XCTAssertTrue(app.buttons["记录"].waitForExistence(timeout: 5))
    }
}
