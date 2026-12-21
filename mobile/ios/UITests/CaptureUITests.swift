import XCTest

final class CaptureUITests: XCTestCase {
    @MainActor
    func testSaveAndReopen() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        let text = "M4 offline " + UUID().uuidString.prefix(8)
        app.launch()
        let record = app.buttons["记录"]
        XCTAssertTrue(record.waitForExistence(timeout: 20))
        record.tap()
        let field = app.textViews.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText(String(text))
        app.buttons["保存"].tap()
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", String(text))).firstMatch
        // 智能搜索可能带回其他收藏及其记忆。只在本次新建的记录范围内核对和忘记原句。
        @MainActor func askSavedNote() {
            XCTAssertTrue(app.buttons["问结果"].waitForExistence(timeout: 6))
            app.buttons["多选"].tap()
            let choice = app.descendants(matching: .any)["选择 " + String(text)].firstMatch
            XCTAssertTrue(choice.waitForExistence(timeout: 6))
            choice.tap()
            app.buttons["更多操作"].tap()
            let ask = app.buttons["问已选 1"]
            XCTAssertTrue(ask.waitForExistence(timeout: 6))
            ask.tap()
        }
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        app.terminate()
        app.launch()
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        row.tap()
        XCTAssertTrue(app.staticTexts["已存本机"].waitForExistence(timeout: 5))

        // 用本次新建的记录验证标记持久化，绝不修改模拟器里原有的资料。
        app.switches["收藏"].tap()
        let star = app.switches["收藏"]
        let saved = XCTNSPredicateExpectation(predicate: NSPredicate(format:"value == '1'"), object:star)
        XCTAssertEqual(XCTWaiter.wait(for:[saved],timeout:6), .completed)
        app.terminate()
        app.launch()
        let fieldSearch = app.textFields.firstMatch
        XCTAssertTrue(fieldSearch.waitForExistence(timeout: 15))
        fieldSearch.tap()
        fieldSearch.typeText(String(text.suffix(8)) + "\n")
        app.buttons["筛选"].tap()
        app.switches["收藏"].tap()
        app.buttons["查看结果"].tap()
        XCTAssertTrue(row.waitForExistence(timeout: 8))
        askSavedNote()
        let overview = app.buttons.matching(NSPredicate(format: "label IN %@", ["提炼要点", "看关键原句"])).firstMatch
        XCTAssertTrue(overview.waitForExistence(timeout: 8))
        overview.tap()
        let preview = app.buttons["预览并用在线 AI 回答"]
        XCTAssertTrue(preview.waitForExistence(timeout: 30))
        let remember = app.buttons["记住原句"].firstMatch
        XCTAssertTrue(remember.waitForExistence(timeout: 6))
        remember.tap()
        let memory = app.buttons["记忆 · 1"]
        XCTAssertTrue(memory.waitForExistence(timeout: 6))
        // 保存原句之后再改稍后读标记，重启核对引用仍指向同一段文字。
        app.buttons["返回"].tap()
        app.buttons["取消选择"].tap()
        XCTAssertTrue(row.waitForExistence(timeout: 6))
        row.tap()
        let later = app.switches["稍后读"]
        XCTAssertTrue(later.waitForExistence(timeout: 6))
        later.tap()
        let marked = XCTNSPredicateExpectation(predicate: NSPredicate(format:"value == '1'"), object:later)
        XCTAssertEqual(XCTWaiter.wait(for:[marked],timeout:6), .completed)
        app.terminate()
        app.launch()
        XCTAssertTrue(fieldSearch.waitForExistence(timeout: 15))
        fieldSearch.tap()
        fieldSearch.typeText(String(text.suffix(8)) + "\n")
        XCTAssertTrue(row.waitForExistence(timeout: 8))
        askSavedNote()
        XCTAssertTrue(memory.waitForExistence(timeout: 8))
        memory.tap()
        let forget = app.buttons["忘记"].firstMatch
        XCTAssertTrue(forget.waitForExistence(timeout: 5))
        forget.tap()
        let empty = app.buttons["记忆 · 0"]
        XCTAssertTrue(empty.waitForExistence(timeout: 6))
        empty.tap()
        overview.tap()
        XCTAssertTrue(preview.waitForExistence(timeout: 30))
        app.buttons["记住这次研究"].firstMatch.tap()
        let saveThread = app.buttons["保存研究"]
        XCTAssertTrue(saveThread.waitForExistence(timeout: 6))
        XCTAssertTrue(saveThread.isHittable)
        saveThread.tap()
        XCTAssertTrue(memory.waitForExistence(timeout: 5))
        memory.tap()
        let resume = app.buttons["继续研究"]
        XCTAssertTrue(resume.waitForExistence(timeout: 5))
        resume.tap()
        let extra = app.buttons["预览并让 AI 补查"]
        XCTAssertTrue(extra.waitForExistence(timeout: 5))
        extra.tap()
        XCTAssertTrue(app.navigationBars["AI 补查预览"].waitForExistence(timeout: 8))
        app.buttons["取消"].tap()
        XCTAssertTrue(memory.waitForExistence(timeout: 6))
        memory.tap()
        app.buttons["忘记研究"].tap()
        XCTAssertTrue(empty.waitForExistence(timeout: 6))
        empty.tap()
        preview.tap()
        let cancel = app.buttons["取消"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 6))
        cancel.tap()
        XCTAssertTrue(preview.waitForExistence(timeout: 6))
        let follow = app.textFields["输入问题"]
        XCTAssertTrue(follow.waitForExistence(timeout: 5))
        follow.tap()
        follow.typeText("offline")
        app.buttons["提问"].tap()
        XCTAssertTrue(preview.waitForExistence(timeout: 30))
        let citation = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", String(text))).firstMatch
        XCTAssertTrue(citation.waitForExistence(timeout: 5))
        citation.tap()
        func waitForLater(_ value: String) {
            let changed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", value), object: later)
            XCTAssertEqual(XCTWaiter.wait(for: [changed], timeout: 6), .completed)
        }
        XCTAssertTrue(later.waitForExistence(timeout: 6))
        later.tap()
        waitForLater("0")
        app.buttons["返回"].tap()
        XCTAssertTrue(preview.waitForExistence(timeout: 6))
        citation.tap()
        waitForLater("0")
        later.tap()
        waitForLater("1")
        app.buttons["编辑资料"].tap()
        let body = app.textViews["正文"]
        XCTAssertTrue(body.waitForExistence(timeout: 6))
        body.typeText(" revised")
        app.buttons["保存"].tap()
        XCTAssertTrue(app.buttons["编辑资料"].waitForExistence(timeout: 6))
        app.buttons["返回"].tap()
        XCTAssertTrue(app.staticTexts["所选资料已更改，请重新选择后提问。"].waitForExistence(timeout: 6))
    }
}
