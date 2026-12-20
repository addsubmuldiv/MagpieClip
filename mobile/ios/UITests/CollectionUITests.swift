import XCTest

@MainActor final class CollectionUITests: XCTestCase {
    let app = XCUIApplication()
    func start() throws {
        continueAfterFailure = false
        app.launch()
        XCTAssertTrue(app.buttons["记录"].waitForExistence(timeout: 20))
        if app.buttons.matching(NSPredicate(format: "label CONTAINS '继续草稿'")).firstMatch.exists {
            throw XCTSkip("保留现有草稿")
        }
    }
    func tap(_ label: String) {
        let item = app.buttons[label].firstMatch
        XCTAssertTrue(item.waitForExistence(timeout: 6), label)
        item.tap()
    }
    func row(_ text: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }
    func enter(_ value: String) {
        tap("记录")
        let input = app.textViews.firstMatch
        input.tap()
        input.typeText(value)
    }
    func testSwipeActionsAndBack() throws {
        try start()
        let text = "Swipe " + UUID().uuidString.prefix(8)
        enter(text)
        tap("保存")
        let item = row(text)
        XCTAssertTrue(item.waitForExistence(timeout: 10))
        // WKWebView 中整行按钮的 swipeLeft() 有时取不到可见范围，用行内坐标模拟实际拖动。
        func drag(_ element: XCUIElement, from: CGFloat, to: CGFloat) {
            let start = element.coordinate(withNormalizedOffset: CGVector(dx: from, dy: 0.5))
            let end = element.coordinate(withNormalizedOffset: CGVector(dx: to, dy: 0.5))
            start.press(forDuration: 0.08, thenDragTo: end, withVelocity: 480, thenHoldForDuration: 0.06)
        }
        drag(item, from: 0.8, to: 0.2)
        XCTAssertTrue(app.buttons["稍后读"].waitForExistence(timeout: 5))
        tap("收藏")
        XCTAssertTrue(app.buttons["收藏"].waitForNonExistence(timeout: 5))
        drag(item, from: 0.2, to: 0.8)
        tap("标为已读")
        XCTAssertTrue(app.buttons["标为已读"].waitForNonExistence(timeout: 5))
        XCTAssertTrue(item.label.contains("已读"))
        item.tap()
        let edit = app.buttons["编辑资料"]
        XCTAssertTrue(edit.waitForExistence(timeout: 5))
        drag(app, from: 0.04, to: 0.10)
        XCTAssertTrue(edit.isHittable)
        drag(app, from: 0.04, to: 0.65)
        XCTAssertTrue(app.buttons["记录"].waitForExistence(timeout: 5))
        XCTAssertTrue(item.isHittable)
    }
    func testSearchFilters() throws {
        try start()
        let input = app.textFields["搜索知识库"]
        input.tap()
        input.typeText("Ferry")
        XCTAssertFalse(app.switches["收藏"].exists)
        tap("筛选")
        for name in ["录音", "收藏", "有想法"] {
            let choice = app.switches[name]
            XCTAssertTrue(choice.waitForExistence(timeout: 5))
            choice.tap()
        }
        tap("查看结果")
        XCTAssertTrue(app.buttons["清除筛选"].exists)
        tap("筛选")
        tap("重置")
        tap("取消")
        // 返回动画完成后列表才重新接受操作。再次打开，逐项确认取消没有提交重置。
        XCTAssertTrue(app.buttons["清除筛选"].waitForExistence(timeout: 5))
        XCTAssertEqual(input.value as? String, "Ferry")
        tap("筛选")
        for name in ["录音", "收藏", "有想法"] {
            XCTAssertEqual(app.switches[name].value as? String, "1", name)
        }
        tap("取消")
        tap("清除筛选")
        XCTAssertEqual(input.value as? String, "Ferry")
    }
    func testCaptureChoices() throws {
        try start()
        let record = app.buttons["记录"]
        // 首次启动时 WebView 可能先返回布局完成前的坐标，等按钮进入底部安全区上方再长按。
        let bottom = app.frame.maxY
        let placed = XCTNSPredicateExpectation(predicate: NSPredicate { element, _ in
            guard let button = element as? XCUIElement else { return false }
            return button.isHittable && button.frame.midY > bottom - 100
        }, object: record)
        XCTAssertEqual(XCTWaiter.wait(for: [placed], timeout: 6), .completed)
        XCTAssertGreaterThanOrEqual(record.frame.width, 90)
        XCTAssertLessThan(record.frame.width, 120)
        XCTAssertFalse(app.buttons["语音"].exists)
        record.press(forDuration: 0.65)
        for name in ["拍照","相册","语音"] {
            XCTAssertTrue(app.buttons[name].isHittable, name)
            XCTAssertLessThan(app.buttons[name].frame.width, 130)
            XCTAssertGreaterThanOrEqual(app.buttons[name].frame.height, 44)
        }
        tap("关闭采集菜单")
        tap("记录")
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        app.textViews.firstMatch.typeText("Keep this draft")
        for name in ["拍照", "选图", "语音记录"] {
            XCTAssertTrue(app.buttons[name].isHittable, name)
        }
        XCTAssertFalse(app.buttons["录音转文字"].exists)
        tap("取消")
        tap("放弃")
        XCTAssertTrue(app.buttons["记录"].waitForExistence(timeout: 6))
    }
    func testDraftAndEdit() throws {
        try start()
        let text = "Ferry " + UUID().uuidString.prefix(8)
        enter(String(text))
        app.terminate()
        app.launch()
        let draft = row("继续草稿")
        XCTAssertTrue(draft.waitForExistence(timeout: 20))
        draft.tap()
        XCTAssertEqual(app.textViews.firstMatch.value as? String, String(text))
        tap("保存")
        let saved = row(String(text))
        XCTAssertTrue(saved.waitForExistence(timeout: 10))
        saved.tap()
        tap("编辑资料")
        let thought = app.textViews.firstMatch
        thought.tap()
        thought.typeText("Check the weather")
        tap("返回")
        tap("继续编辑")
        XCTAssertEqual(thought.value as? String, "Check the weather")
        app.terminate()
        app.launch()
        XCTAssertTrue(saved.waitForExistence(timeout: 20))
        saved.tap()
        XCTAssertTrue(thought.waitForExistence(timeout: 6))
        XCTAssertEqual(thought.value as? String, "Check the weather")
        tap("返回")
        tap("保存并返回")
        XCTAssertTrue(saved.waitForExistence(timeout: 8))
        saved.tap()
        XCTAssertTrue(app.staticTexts["Check the weather"].waitForExistence(timeout: 6))
        tap("编辑资料")
        thought.tap()
        thought.typeText(" later")
        XCTAssertTrue(app.staticTexts["草稿已暂存，尚未保存修改"].waitForExistence(timeout: 6))
        tap("返回")
        tap("放弃修改")
        saved.tap()
        XCTAssertTrue(app.staticTexts["Check the weather"].waitForExistence(timeout: 6))
    }
    func testSourceActions() throws {
        try start()
        let host = "ferry" + UUID().uuidString.prefix(6).lowercased() + ".example.org"
        enter("https://" + host + "/trips")
        tap("保存")
        let item = row(host)
        XCTAssertTrue(item.waitForExistence(timeout: 10))
        item.tap()
        for name in ["打开原文","复制链接","分享链接","补充想法"] {
            XCTAssertTrue(app.buttons[name].waitForExistence(timeout: 6),name)
        }
        XCTAssertFalse(app.buttons["问这条记录"].exists)
    }
}
