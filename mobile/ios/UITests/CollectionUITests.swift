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
    func waitForText(_ field: XCUIElement, _ text: String) {
        let appeared = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", text), object: field)
        XCTAssertEqual(XCTWaiter.wait(for: [appeared], timeout: 5), .completed)
    }
    func enter(_ value: String) {
        tap("记录")
        let input = app.textViews.firstMatch
        input.tap()
        input.typeText(value)
    }
    func testQuestionProject() throws {
        try start()
        tap("问 AI")
        tap("按项目提问")
        tap("全部本机记录")
        XCTAssertTrue(row("本机知识库").waitForExistence(timeout: 5))
        tap("返回")
        XCTAssertTrue(app.buttons["记录"].waitForExistence(timeout: 5))
    }

    func testRecordButtonFollowsScroll() throws {
        try start()
        let record = app.buttons["记录"]
        let search = app.textFields["搜索知识库"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        let before = search.frame.minY
        let window = app.windows.firstMatch
        func drag(_ from: CGFloat, _ to: CGFloat) {
            let a = window.coordinate(withNormalizedOffset: CGVector(dx: 0.18, dy: from))
            let b = window.coordinate(withNormalizedOffset: CGVector(dx: 0.18, dy: to))
            a.press(forDuration: 0.08, thenDragTo: b, withVelocity: 410, thenHoldForDuration: 0.28)
        }
        XCTAssertTrue(record.isHittable)
        // 从按钮左边原先被整条遮住的位置起手。
        drag(0.91, 0.48)
        if search.frame.minY >= before - 5 { throw XCTSkip("需要足够多的记录使首页能滚动") }
        XCTAssertTrue(record.waitForNonExistence(timeout: 4))
        if search.frame.minY < before - 240 {
            drag(0.54, 0.60)
            XCTAssertLessThan(search.frame.minY, before - 5)
            XCTAssertFalse(record.exists)
        }
        drag(0.27, 0.91)
        XCTAssertTrue(record.waitForExistence(timeout: 4))
        XCTAssertTrue(record.isHittable)
    }

    func testPullFromHome() throws {
        try start()
        let window = app.windows.firstMatch
        let start = window.coordinate(withNormalizedOffset: CGVector(dx: 0.42, dy: 0.42))
        let short = start.withOffset(CGVector(dx: 0, dy: 32))
        start.press(forDuration: 0.07, thenDragTo: short, withVelocity: 200, thenHoldForDuration: 0.12)
        XCTAssertFalse(app.staticTexts["已刷新本机记录"].exists)
        let end = start.withOffset(CGVector(dx: 0, dy: 168))
        start.press(forDuration: 0.07, thenDragTo: end, withVelocity: 420, thenHoldForDuration: 0.12)
        let result = app.staticTexts.matching(NSPredicate(format:
            "label == '已刷新本机记录' OR label BEGINSWITH '已同步 ' OR label BEGINSWITH '同步未完成' OR label CONTAINS '条待核对'")).firstMatch
        XCTAssertTrue(result.waitForExistence(timeout: 4))
        XCTAssertTrue(app.buttons["记录"].exists)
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
        XCTAssertTrue(app.buttons["收藏"].waitForExistence(timeout: 5))
        tap("收藏")
        XCTAssertTrue(app.buttons["收藏"].waitForNonExistence(timeout: 5))
        drag(item, from: 0.2, to: 0.8)
        tap("稍后读")
        XCTAssertTrue(app.buttons["稍后读"].waitForNonExistence(timeout: 5))
        XCTAssertFalse(item.label.contains("已读"))
        item.tap()
        let edit = app.buttons["编辑资料"]
        XCTAssertTrue(edit.waitForExistence(timeout: 5))
        XCTAssertEqual(app.switches["收藏"].value as? String, "1")
        XCTAssertEqual(app.switches["稍后读"].value as? String, "1")
        XCTAssertFalse(app.switches["已读"].exists)
        XCTAssertFalse(app.buttons["标记已读"].exists)
        drag(app, from: 0.04, to: 0.10)
        XCTAssertTrue(edit.isHittable)
        drag(app, from: 0.04, to: 0.65)
        XCTAssertTrue(app.buttons["记录"].waitForExistence(timeout: 5))
        XCTAssertTrue(item.isHittable)
    }
    func testSwipeDeleteRequiresConfirmation() throws {
        try start()
        let title = "SwipeDelete" + UUID().uuidString.prefix(8)
        enter(title)
        tap("保存")
        if app.buttons["仅保存"].waitForExistence(timeout: 2) { tap("仅保存") }
        let note = row(title)
        XCTAssertTrue(note.waitForExistence(timeout: 8))
        func revealDelete() {
            let from = note.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.5))
            let to = note.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.5))
            from.press(forDuration: 0.08, thenDragTo: to, withVelocity: 480, thenHoldForDuration: 0.1)
            let delete = app.buttons["删除"]
            XCTAssertTrue(delete.waitForExistence(timeout: 5))
            XCTAssertTrue(app.buttons["收藏"].exists)
            XCTAssertGreaterThan(delete.frame.midX, app.buttons["收藏"].frame.midX)
            delete.tap()
            XCTAssertTrue(app.buttons["确认删除"].waitForExistence(timeout: 5))
        }
        revealDelete()
        tap("取消")
        XCTAssertTrue(note.isHittable)
        revealDelete()
        tap("确认删除")
        XCTAssertTrue(app.buttons["确认删除"].waitForNonExistence(timeout: 6))
        XCTAssertTrue(note.waitForNonExistence(timeout: 4))
        app.terminate()
        try start()
        XCTAssertFalse(note.exists)
    }

    #if targetEnvironment(simulator)
    func testBatchSelection() throws {
        try start()
        func localCount() throws -> String {
            tap("设置")
            guard app.buttons["连接 NAS 同步"].waitForExistence(timeout: 5) else {
                throw XCTSkip("批量删除只在未连接个人库的模拟器中运行")
            }
            let count = app.staticTexts.matching(NSPredicate(format:
                "label MATCHES %@ OR value MATCHES %@", #".*[0-9]+ 条.*"#, #".*[0-9]+ 条.*"#)).firstMatch
            XCTAssertTrue(count.waitForExistence(timeout: 5))
            let result = count.label.isEmpty ? (count.value as? String ?? "") : count.label
            tap("返回知识库")
            XCTAssertTrue(app.buttons["记录"].waitForExistence(timeout: 6))
            return result
        }
        let baseline = try localCount()
        let markers = (0..<2).map { _ in "Batch" + UUID().uuidString.prefix(8) }
        for text in markers {
            enter(text)
            tap("保存")
            if app.buttons["仅保存"].waitForExistence(timeout: 2) { tap("仅保存") }
            XCTAssertTrue(row(text).waitForExistence(timeout: 8))
        }
        // WKWebView 中带 aria-pressed 的行可能以开关而非普通按钮暴露。
        func choice(_ text: String) -> XCUIElement {
            app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "选择 " + text)).firstMatch
        }
        func verifyPair() {
            XCTAssertTrue(app.staticTexts["已选 2 条"].waitForExistence(timeout: 5))
            for text in markers { XCTAssertTrue(choice(text).exists) }
        }
        func verifyConfirmation() {
            XCTAssertTrue(app.buttons["确认删除"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.staticTexts["删除这 2 条记录？"].exists)
            for text in markers { XCTAssertTrue(app.staticTexts[text].exists, text) }
        }
        func capture(_ name: String) {
            let shot = XCTAttachment(screenshot: app.screenshot())
            shot.name = name
            shot.lifetime = .keepAlways
            add(shot)
        }
        func selectPair() {
            row(markers[1]).coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.8)
            XCTAssertTrue(app.staticTexts["已选 1 条"].waitForExistence(timeout: 5))
            choice(markers[0]).tap()
            verifyPair()
        }
        selectPair()
        capture("selection")
        tap("更多操作")
        capture("batchMenu")
        for label in ["收藏", "稍后读", "问已选"] {
            XCTAssertTrue(row(label).waitForExistence(timeout: 5), label)
        }
        tap("问已选 2")
        tap("返回")
        verifyPair()
        tap("更多操作")
        tap("收藏")
        XCTAssertTrue(app.buttons["记录"].waitForExistence(timeout: 8))
        selectPair()
        tap("更多操作")
        XCTAssertTrue(app.buttons["取消收藏"].waitForExistence(timeout: 5))
        tap("稍后读")
        XCTAssertTrue(app.buttons["记录"].waitForExistence(timeout: 8))
        selectPair()
        tap("更多操作")
        XCTAssertTrue(app.buttons["移出稍后读"].waitForExistence(timeout: 5))
        tap("删除")
        verifyConfirmation()
        capture("deleting")
        tap("取消")
        verifyPair()
        tap("更多操作")
        tap("删除")
        verifyConfirmation()
        tap("确认删除")
        XCTAssertTrue(app.buttons["记录"].waitForExistence(timeout: 8))
        for text in markers { XCTAssertFalse(row(text).exists) }
        app.terminate()
        try start()
        for text in markers { XCTAssertFalse(row(text).exists) }
        XCTAssertEqual(try localCount(), baseline)
    }
    #endif

    func testSearchFilters() throws {
        try start()
        let input = app.textFields["搜索知识库"]
        input.tap()
        input.typeText("Ferry")
        XCTAssertFalse(app.switches["收藏"].exists)
        tap("筛选")
        XCTAssertTrue(app.switches["稍后读"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.switches["未读"].exists)
        XCTAssertFalse(app.switches["已读"].exists)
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
    // 采集栏直接挨着系统键盘。键盘收起时只留安全区，不出现网页表单的上下箭头和完成栏。
    func checkCaptureBar() {
        let keyboard = app.keyboards.firstMatch
        let mic = app.buttons["语音记录"].firstMatch
        let bottom = app.frame.maxY
        // 系统的候选词条在 XCTest 的 Keyboard 框外，用它的上沿测量实际间距。
        let suggestions = app.buttons["更多建议"].firstMatch
        let aligned = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            guard mic.isHittable else { return false }
            let visible = keyboard.exists && keyboard.frame.height > 120
            let top = visible && suggestions.exists ? suggestions.frame.minY : (visible ? keyboard.frame.minY : bottom)
            let gap = top - mic.frame.maxY
            return gap >= -1 && gap <= (visible ? 20 : 55)
        }, object: mic)
        XCTAssertEqual(XCTWaiter.wait(for: [aligned], timeout: 5), .completed)
        XCTAssertFalse(app.buttons["完成"].exists)
    }
    #if targetEnvironment(simulator)
    func testQuickRecordBarSpacing() throws {
        try start()
        tap("记录")
        app.textViews["记录内容"].typeText("Layout check")
        waitForText(app.textViews["记录内容"], "Layout check")
        checkCaptureBar()
        let screen = XCTAttachment(screenshot: app.screenshot())
        screen.name = "输入后采集栏"
        screen.lifetime = .keepAlways
        add(screen)
        tap("快速记录")
        let mic = app.buttons["语音记录"].firstMatch
        let bottom = app.frame.maxY
        let lowered = XCTNSPredicateExpectation(predicate: NSPredicate { element, _ in
            guard let button = element as? XCUIElement else { return false }
            return button.isHittable && (0...55).contains(bottom - button.frame.maxY)
        }, object: mic)
        XCTAssertEqual(XCTWaiter.wait(for: [lowered], timeout: 5), .completed)
        let closed = XCTAttachment(screenshot: app.screenshot())
        closed.name = "收起键盘后采集栏"
        closed.lifetime = .keepAlways
        add(closed)
        tap("取消")
        tap("放弃")
    }
    #endif
    func testQuickRecordKeyboard() throws {
        try start()
        // 不点正文或用 typeText 代为唤起。第三方九宫格可能只暴露系统切换键，
        // 所以同时核对采集栏是否为键盘让出了高度，排除只有输入辅助栏的情况。
        let keyboard = app.keyboards.firstMatch
        let globe = app.buttons["下一个键盘"].firstMatch
        let mic = app.buttons["语音记录"].firstMatch
        let bottom = app.frame.maxY
        for attempt in 1...2 {
            XCTAssertTrue(keyboard.waitForNonExistence(timeout: 5))
            XCTAssertTrue(globe.waitForNonExistence(timeout: 5))
            tap("记录")
            let raised = XCTNSPredicateExpectation(predicate: NSPredicate { element, _ in
                guard let button = element as? XCUIElement else { return false }
                return button.isHittable && button.frame.maxY < bottom - 160
            }, object: mic)
            XCTAssertEqual(XCTWaiter.wait(for: [raised], timeout: 6), .completed)
            if keyboard.exists {
                XCTAssertTrue(keyboard.keys.firstMatch.waitForExistence(timeout: 3))
            } else {
                XCTAssertTrue(globe.waitForExistence(timeout: 3))
            }
            XCTAssertFalse(app.buttons["完成"].exists)
            let screen = XCTAttachment(screenshot: app.screenshot())
            screen.name = "键盘第\(attempt)次"
            screen.lifetime = .keepAlways
            add(screen)
            tap("取消")
            XCTAssertTrue(app.buttons["记录"].waitForExistence(timeout: 5))
        }
    }
    #if targetEnvironment(simulator)
    func testRichPhoto() throws {
        try start()
        func capture(_ name: String) {
            let shot = XCTAttachment(screenshot: app.screenshot())
            shot.name = name
            shot.lifetime = .keepAlways
            add(shot)
        }
        func choose(_ action: String) throws {
            tap(action)
            XCTAssertTrue(app.navigationBars["照片"].waitForExistence(timeout: 10))
            let images = app.images.matching(identifier: "PXGGridLayout-Info")
            XCTAssertTrue(images.firstMatch.waitForExistence(timeout: 5))
            images.element(boundBy: min(images.count-1, action == "选图" ? 1 : 2)).tap()
            let done = app.navigationBars["照片"].buttons["完成"]
            XCTAssertTrue(done.isEnabled)
            done.tap()
        }
        let name = "Coast " + UUID().uuidString.prefix(5)
        enter("## " + name)
        let quick = app.textViews["记录内容"]
        waitForText(quick, String(name))
        quick.typeText("\n")
        quick.typeText("Before the tide")
        try choose("选图")
        XCTAssertTrue(app.buttons["提取图片文字"].waitForExistence(timeout: 10))
        capture("快速记录插图")
        // WKWebView 把正文整体作为一个 TextView 暴露给辅助功能，点中间的附图检查触摸操作。
        quick.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.42)).tap()
        tap("上移")
        tap("下移")
        tap("移除图片")
        XCTAssertTrue(app.buttons["提取图片文字"].waitForNonExistence(timeout: 4))
        tap("撤销")
        XCTAssertTrue(app.buttons["提取图片文字"].waitForExistence(timeout: 4))
        tap("重做")
        XCTAssertTrue(app.buttons["提取图片文字"].waitForNonExistence(timeout: 4))
        tap("撤销")
        XCTAssertTrue(app.buttons["提取图片文字"].waitForExistence(timeout: 4))
        // 从删除前逐步回到最初的插入点，再验证整次插图能被撤销并重做。
        tap("撤销")
        tap("撤销")
        tap("撤销")
        XCTAssertTrue(app.buttons["提取图片文字"].waitForNonExistence(timeout: 4))
        tap("重做")
        XCTAssertTrue(app.buttons["提取图片文字"].waitForExistence(timeout: 4))
        quick.typeText("After the tide")
        checkCaptureBar()
        capture("图下继续写")
        tap("保存")
        let item = row(String(name))
        XCTAssertTrue(item.waitForExistence(timeout: 8))
        item.tap()
        XCTAssertTrue(app.staticTexts["After the tide"].waitForExistence(timeout: 5))
        capture("阅读图文")
        tap("编辑资料")
        let body = app.textViews["正文"]
        XCTAssertTrue(body.waitForExistence(timeout: 4))
        capture("再编辑图文")
        try choose("相册")
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == 1"), object: app.buttons["保存"])
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 10), .completed)
        capture("已有记录插图")
        app.terminate()
        app.launch()
        XCTAssertTrue(item.waitForExistence(timeout: 15))
        item.tap()
        XCTAssertTrue(body.waitForExistence(timeout: 8))
        XCTAssertTrue((body.value as? String)?.contains("After the tide") == true)
        tap("保存")
        XCTAssertTrue(app.buttons["编辑资料"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.staticTexts["Before the tide"].exists)
        XCTAssertTrue(app.staticTexts["After the tide"].exists)
        capture("已保存两张图")
    }
    // 模拟器可能只有系统取景界面，没有图像输入。验证三条入口及取消后保留草稿。
    func testCameraFromMenu() throws {
        try start()
        let record = app.buttons["记录"]
        let camera = app.buttons["拍照"].firstMatch
        let shutter = app.buttons["PhotoCapture"]
        let dismiss = app.buttons["DismissButton"]
        func capture(_ name: String) {
            let screen = XCTAttachment(screenshot: app.screenshot())
            screen.name = name
            screen.lifetime = .keepAlways
            add(screen)
        }
        record.press(forDuration: 0.65)
        XCTAssertTrue(camera.waitForExistence(timeout: 5))
        let dy = camera.frame.midY - record.frame.midY
        capture("知识库长按菜单")
        camera.tap()
        if !shutter.waitForExistence(timeout: 12) {
            try XCTSkipIf(app.staticTexts["相机暂时不可用，可以从相册选图。"].exists, "此模拟器不支持相机")
            XCTFail("点选拍照没有打开系统相机")
            return
        }
        dismiss.tap()
        XCTAssertTrue(record.waitForExistence(timeout: 6))
        let start = record.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        start.press(forDuration: 0.68, thenDragTo: start.withOffset(CGVector(dx: 0, dy: dy)),
                    withVelocity: 390, thenHoldForDuration: 0.13)
        XCTAssertTrue(shutter.waitForExistence(timeout: 10))
        capture("滑选拍照")
        dismiss.tap()
        XCTAssertTrue(record.waitForExistence(timeout: 6))
        let draft = "Keep camera draft"
        enter(draft)
        tap("拍照")
        XCTAssertTrue(shutter.waitForExistence(timeout: 8))
        dismiss.tap()
        let text = app.textViews["记录内容"]
        XCTAssertTrue(text.waitForExistence(timeout: 6))
        XCTAssertEqual(text.value as? String, draft)
        XCTAssertFalse(app.buttons["移除图片"].exists)
        tap("取消")
        tap("放弃")
        XCTAssertTrue(record.waitForExistence(timeout: 5))
    }
    #endif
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
        let thought = app.textViews["我的想法"]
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
    func testEditBody() throws {
        try start()
        let text = "Original " + UUID().uuidString.prefix(6)
        let revised = "Edited " + UUID().uuidString.prefix(6)
        enter(text)
        tap("保存")
        let item = row(text)
        XCTAssertTrue(item.waitForExistence(timeout: 8))
        item.tap()
        tap("编辑资料")
        let body = app.textViews["正文"]
        XCTAssertTrue(body.waitForExistence(timeout: 5))
        XCTAssertEqual(body.value as? String, text)
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        body.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: text.count))
        tap("保存")
        XCTAssertTrue(app.staticTexts["请填写正文或来源，避免保存空记录。"].waitForExistence(timeout: 4))
        body.tap()
        // XCTest 会在 WebKit 处理完一批字符前发出下一次回车，分步确认两段的实际内容。
        body.typeText(String(revised))
        waitForText(body, String(revised))
        body.typeText("\n")
        body.typeText("A second line")
        tap("返回")
        tap("继续编辑")
        XCTAssertTrue((body.value as? String)?.contains(revised) ?? false)
        app.terminate()
        app.launch()
        XCTAssertTrue(item.waitForExistence(timeout: 15))
        item.tap()
        XCTAssertTrue(body.waitForExistence(timeout: 6))
        XCTAssertEqual((body.value as? String)?.components(separatedBy: "\n\n"), [String(revised), "A second line"])
        tap("返回")
        tap("保存并返回")
        let changed = row(revised)
        XCTAssertTrue(changed.waitForExistence(timeout: 6))
        app.terminate()
        app.launch()
        XCTAssertTrue(changed.waitForExistence(timeout: 15))
        changed.tap()
        tap("编辑资料")
        XCTAssertEqual((body.value as? String)?.components(separatedBy: "\n\n"), [String(revised), "A second line"])
        body.typeText(" discard")
        tap("返回")
        tap("放弃修改")
        XCTAssertTrue(changed.waitForExistence(timeout: 6))
        changed.tap()
        tap("编辑资料")
        XCTAssertEqual((body.value as? String)?.components(separatedBy: "\n\n"), [String(revised), "A second line"])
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
        tap("补充想法")
        let thought = app.textViews["我的想法"]
        XCTAssertTrue(thought.waitForExistence(timeout: 5))
        thought.typeText("Check the tide")
        tap("保存")
        XCTAssertTrue(app.staticTexts["Check the tide"].waitForExistence(timeout: 6))
        tap("编辑资料")
        let body = app.textViews["正文"]
        XCTAssertTrue(body.waitForExistence(timeout: 5))
        body.typeText("Harbour details")
        tap("保存")
        XCTAssertTrue(app.buttons["问这条记录"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["打开原文"].exists)
        tap("返回")
        let revised = row("Harbour details")
        XCTAssertTrue(revised.waitForExistence(timeout: 6))
        revised.tap()
        tap("编辑资料")
        XCTAssertEqual(body.value as? String, "Harbour details")
        XCTAssertEqual(thought.value as? String, "Check the tide")
        XCTAssertEqual(app.textFields["来源"].value as? String, "https://" + host + "/trips")
    }
}
