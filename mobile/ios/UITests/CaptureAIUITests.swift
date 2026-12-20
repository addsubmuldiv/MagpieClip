import XCTest

// 只在空白测试模拟器检验本机整理与发送前取消。全程不输入服务密钥。
#if targetEnvironment(simulator)
@MainActor final class CaptureAIUITests: XCTestCase {
    let app = XCUIApplication()
    func tap(_ label: String) {
        let button = app.buttons[label].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 8), label)
        button.tap()
    }
    func start() throws {
        continueAfterFailure = false
        app.launch()
        XCTAssertTrue(app.buttons["记录"].waitForExistence(timeout: 60))
        if app.buttons.matching(NSPredicate(format: "label CONTAINS '继续草稿'")).firstMatch.exists {
            throw XCTSkip("保留已有草稿")
        }
    }
    func testReviewAndSave() throws {
        try start()
        tap("记录")
        let field = app.textViews["记录内容"]
        XCTAssertTrue(field.waitForExistence(timeout: 6))
        field.tap()
        let title = "Harbor Ferry " + String(Int.random(in: 100000...999999))
        field.typeText(title)
        tap("AI 整理")
        let local = app.buttons["在本机提取"]
        if app.buttons["用设备端 AI 整理"].exists {
            throw XCTSkip("设备端模型已启用，另行验证生成内容")
        }
        XCTAssertTrue(local.waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["预览并用在线 AI 整理"].exists)
        local.tap()
        XCTAssertTrue(app.textFields["建议标题"].waitForExistence(timeout: 8))
        let screen = XCTAttachment(screenshot: app.screenshot())
        screen.name = "核对整理结果"
        screen.lifetime = .keepAlways
        add(screen)
        app.switches["整理转写"].tap()
        tap("预览并用在线 AI 整理")
        XCTAssertTrue(app.navigationBars["在线整理预览"].waitForExistence(timeout: 8))
        app.navigationBars["在线整理预览"].buttons["取消"].tap()
        app.switches["标题和标签"].tap()
        local.tap()
        tap("应用")
        tap("保存")
        let item = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
        XCTAssertTrue(item.waitForExistence(timeout: 20))
        app.terminate()
        app.launch()
        XCTAssertTrue(item.waitForExistence(timeout: 60))
        item.tap()
        let tags = app.staticTexts.matching(NSPredicate(format: "label CONTAINS '#Harbor' OR value CONTAINS '#Harbor'")).firstMatch
        XCTAssertTrue(tags.waitForExistence(timeout: 10))
        tap("编辑资料")
        tap("AI 整理")
        XCTAssertTrue(app.buttons["在本机提取"].waitForExistence(timeout: 5))
    }
    func testAutomaticTags() throws {
        try start()
        tap("设置")
        let auto = app.switches["自动生成标题和标签"]
        XCTAssertTrue(auto.waitForExistence(timeout: 8))
        let restore = auto.value as? String == "0"
        if restore { auto.tap() }
        tap("返回知识库")
        tap("记录")
        let field = app.textViews["记录内容"]
        XCTAssertTrue(field.waitForExistence(timeout: 8))
        field.tap()
        let title = "Falcon " + String(Int.random(in: 100000...999999))
        field.typeText(title)
        tap("保存")
        let item = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
        XCTAssertTrue(item.waitForExistence(timeout: 20))
        item.tap()
        let tags = app.staticTexts.matching(NSPredicate(format: "label CONTAINS '#Falcon' OR value CONTAINS '#Falcon'")).firstMatch
        XCTAssertTrue(tags.waitForExistence(timeout: 15))
        if restore {
            tap("返回")
            tap("设置")
            XCTAssertTrue(auto.waitForExistence(timeout: 8))
            auto.tap()
            tap("返回知识库")
        }
    }
}
#endif
