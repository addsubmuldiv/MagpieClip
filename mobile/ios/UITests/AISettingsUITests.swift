import XCTest

final class AISettingsUITests: XCTestCase {
    #if targetEnvironment(simulator)
    @MainActor
    func testRoutingChoices() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        func tap(_ query: XCUIElement) {
            XCTAssertTrue(query.exists || query.waitForExistence(timeout: 10))
            // 某些系统下 SwiftUI 表单的可见按钮会被 XCTest 算出 (-1,-1) 的点击位置。
            if !query.isHittable && app.frame.contains(query.frame) {
                query.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            } else {
                query.tap()
            }
        }
        func open() {
            app.launch()
            tap(app.buttons["设置"])
            tap(app.buttons["AI 设置"])
            XCTAssertTrue(app.buttons["从电脑扫码导入"].waitForExistence(timeout: 8))
        }
        func row(_ name: String) -> XCUIElement {
            app.buttons.matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch
        }
        func select(_ label: String, _ id: String) {
            let option = row(label)
            tap(option)
            let search = app.searchFields.firstMatch
            if !search.waitForExistence(timeout: 2) { tap(option) }
            tap(search)
            search.typeText(id)
            if app.buttons["Continue"].exists { app.buttons["Continue"].tap() }
            let manual = app.buttons["useManualModel"]
            tap(manual)
            if !app.navigationBars["按功能选择模型"].waitForExistence(timeout: 2) && manual.exists {
                tap(manual)
            }
            XCTAssertTrue(app.navigationBars["按功能选择模型"].waitForExistence(timeout: 6))
        }
        open()
        let remove = app.buttons["删除本机配置"]
        if remove.exists { throw XCTSkip("保留已有配置") }
        // 使用没有模型列表路径的地址，验证离线手输、保存和重启后恢复。
        let address = app.textFields["服务网址"]
        XCTAssertTrue(address.waitForExistence(timeout: 6))
        address.coordinate(withNormalizedOffset: CGVector(dx: 0.99, dy: 0.5)).tap()
        address.typeText("/fixture")
        XCTAssertTrue((address.value as? String)?.hasSuffix("/fixture") == true)
        let key = app.secureTextFields.firstMatch
        if !key.isHittable { app.swipeUp() }
        key.tap()
        key.typeText("syntheticfixture")
        if !row("按功能选择模型").isHittable { app.swipeUp() }
        XCTAssertTrue(row("按功能选择模型").isEnabled)
        tap(row("按功能选择模型"))
        XCTAssertTrue(app.navigationBars["按功能选择模型"].waitForExistence(timeout: 6))
        select("轻量备用模型", "test-mini")
        app.swipeUp()
        select("知识库问答", "test-large")
        XCTAssertTrue(row("test-large").waitForExistence(timeout: 6))
        app.swipeUp()
        XCTAssertEqual(app.switches.matching(identifier: "保存时允许在线补全").firstMatch.value as? String, "0")
        tap(app.navigationBars["按功能选择模型"].buttons.firstMatch)
        tap(app.buttons["保存到本机"])
        XCTAssertTrue(app.buttons["保存到本机"].waitForNonExistence(timeout: 6))
        app.terminate()
        open()
        tap(row("按功能选择模型"))
        XCTAssertTrue(row("test-mini").waitForExistence(timeout: 6))
        app.swipeUp()
        XCTAssertTrue(row("test-large").waitForExistence(timeout: 6))
        tap(app.navigationBars["按功能选择模型"].buttons.firstMatch)
        tap(remove)
        tap(app.alerts.buttons["删除"])
    }
    #endif

    @MainActor
    func testLocalProfile() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        func openSettings() {
            app.launch()
            let settings = app.buttons["设置"]
            XCTAssertTrue(settings.waitForExistence(timeout: 20))
            settings.tap()
            let ai = app.buttons.matching(NSPredicate(format: "label CONTAINS 'AI 设置'")).firstMatch
            XCTAssertTrue(ai.waitForExistence(timeout: 6))
            ai.tap()
            XCTAssertTrue(app.buttons["从电脑扫码导入"].waitForExistence(timeout: 8))
        }
        openSettings()
        // 不覆盖已有配置，不请求网络。只删除本测试在空白环境中创建的模拟配置。
        let remove = app.buttons["删除本机配置"]
        if remove.exists { throw XCTSkip("保留已有配置") }
        let save = app.buttons["保存到本机"]
        XCTAssertFalse(save.isEnabled)
        let key = app.secureTextFields.firstMatch
        key.tap()
        key.typeText("syntheticfixture")
        XCTAssertTrue(save.isEnabled)
        save.tap()
        XCTAssertTrue(save.waitForNonExistence(timeout: 6))
        #if targetEnvironment(simulator)
        // 只检查默认动作，不点发送。已有草稿或关闭在线功能时不改动用户选择。
        if app.switches["使用在线 AI"].value as? String == "1" {
            app.buttons["返回知识库"].tap()
            XCTAssertTrue(app.buttons["记录"].waitForExistence(timeout: 8))
            if !app.buttons.matching(NSPredicate(format: "label CONTAINS '继续草稿'")).firstMatch.exists {
                app.buttons["记录"].tap()
                let field = app.textViews["记录内容"]
                XCTAssertTrue(field.waitForExistence(timeout: 8))
                XCTAssertTrue((field.value as? String ?? "").isEmpty || field.value as? String == "记下此刻的想法…")
                field.tap()
                field.typeText("Routing check")
                app.buttons["AI 整理"].tap()
                let voice = app.switches["整理转写"]
                XCTAssertTrue(voice.waitForExistence(timeout: 8))
                let direct = app.buttons["用在线 AI 整理转写"]
                XCTAssertFalse(direct.exists)
                voice.tap()
                XCTAssertTrue(direct.waitForExistence(timeout: 8))
                app.buttons["取消"].firstMatch.tap()
                app.buttons["取消"].firstMatch.tap()
                app.buttons["放弃"].firstMatch.tap()
            }
        }
        #endif
        app.terminate()
        openSettings()
        XCTAssertTrue(remove.waitForExistence(timeout: 5))
        XCTAssertTrue(save.isEnabled)
        remove.tap()
        app.alerts.buttons["删除"].tap()
        XCTAssertTrue(save.waitForNonExistence(timeout: 6))
        app.terminate()
        openSettings()
        XCTAssertFalse(remove.exists)
        XCTAssertFalse(save.isEnabled)
        app.buttons["取消"].tap()
    }
}
