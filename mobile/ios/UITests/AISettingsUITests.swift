import XCTest

final class AISettingsUITests: XCTestCase {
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
