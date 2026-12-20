// 在 Mac 上和 mobile/ios/App/{AIProfile,LocalAssistant}.swift 一起编译。只构造请求，不访问网络或钥匙串。
import Foundation

@main struct ModelRoutingTests {
    static func main() throws {
        let old = #"{"address":"https://example.invalid/v1/responses","model":"default","key":"fixture","form":"responses"}"#
        var profile = try JSONDecoder().decode(AIProfile.self, from: Data(old.utf8))
        precondition(profile.catalogURL?.absoluteString == "https://example.invalid/v1/models")
        precondition(profile.selectedModel(for: .index) == nil)
        precondition(profile.selectedModel(for: .tasks) == "default")
        let original = profile
        profile.useOpenAITiers(research: true)
        precondition(profile == original)
        var preset = AIProfile()
        preset.key = "fixture"
        precondition(preset.selectedModel(for: .tasks) == "gpt-6-luna")
        preset.useOpenAITiers(research: true)
        precondition(preset.selectedModel(for: .brief) == "gpt-6-luna")
        precondition(preset.selectedModel(for: .translate) == "gpt-6.1-terra")
        precondition(preset.selectedModel(for: .plan) == "gpt-6.1-terra")
        precondition(preset.selectedModel(for: .answer) == "gpt-6.3-astra")
        precondition(preset.selectedModel(for: .research) == "gpt-6.3-astra")
        let study = [Excerpt(title: "深度研究要求", text: preset.researchRecipient + "\n研究", image: nil),
                     Excerpt(title: "[1] 新记录", text: String(repeating: "完整原文", count: 10000), image: nil)]
        precondition(AIWork.detect(study) == .research)
        precondition(allowsAutomaticRequest(study, profile: preset))
        let largeStudy = [study[0], Excerpt(title: "[1] 项目资料", text: "开放研究", image: nil)] +
            (2...150).map { Excerpt(title: "[\($0)] 证据", text: "原始资料", image: nil) }
        precondition(allowsAutomaticRequest(largeStudy, profile: preset))
        var changed = preset
        changed.address = "https://example.invalid/v1/responses"
        precondition(!allowsAutomaticRequest(study, profile: changed))
        changed = preset
        changed.assignments?["research"] = "other"
        precondition(!allowsAutomaticRequest(study, profile: changed))
        let reportRequest = try preset.selecting(.research).request(prompt: study[1].text, instructions: "测试", outputLimit: 16_384)
        let reportData = try JSONSerialization.jsonObject(with: reportRequest.httpBody!) as! [String: Any]
        precondition(reportData["input"] as? String == study[1].text)
        precondition(reportData["max_output_tokens"] as? Int == 16_384)
        let questionRequest = try preset.selecting(.answer).request(prompt: "模拟", instructions: "测试")
        precondition(questionRequest.timeoutInterval == 180)
        preset.useOpenAITiers(research: false)
        precondition(preset.selectedModel(for: .answer) == "gpt-6.1-terra")
        precondition(preset.key == "fixture" && preset.backgroundIndex != true)
        let names = try AIProfile.modelNames(Data(#"{"data":[{"id":"small"},{"id":"large"},{"id":"small"},{"id":""}]}"#.utf8))
        precondition(names == ["large", "small"])
        profile.lightweight = "small"
        profile.assignments = ["answer": "large", "image": "vision", "translate": "bilingual"]
        let restored = try JSONDecoder().decode(AIProfile.self, from: JSONEncoder().encode(profile))
        func row(_ title: String, _ image: String? = nil) -> Excerpt { Excerpt(title: title, text: "模拟资料", image: image) }
        let task = row("记录整理要求")
        let question = row("用户问题")
        let cases: [([Excerpt], AIWork, String)] = [
            ([task, row("标题和标签")], .index, "small"),
            ([task, row("整理转写")], .voice, "small"),
            ([task, row("提炼摘要")], .brief, "small"),
            ([task, row("提取待办")], .tasks, "small"),
            ([task, row("中英互译")], .translate, "bilingual"),
            ([task, row("理解图片", "photo")], .image, "vision"),
            ([question, row("[1] 文献")], .answer, "large"),
            ([row("本地检索工具说明"), question], .plan, "default"),
        ]
        for (rows, task, expected) in cases {
            precondition(AIWork.detect(rows) == task)
            precondition(allowsAutomaticRequest(rows, profile: restored))
            var selected = restored.selecting(AIWork.detect(rows))
            for form in ["chat", "responses"] {
                selected.form = form
                selected.address = "https://example.invalid/v1/" + (form == "chat" ? "chat/completions" : "responses")
                precondition(selected.catalogURL == profile.catalogURL)
                let request = try selected.request(prompt: "测试", instructions: "测试")
                let json = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
                precondition(json["model"] as? String == expected)
            }
        }
        let background = [task, row("自动生成标题和标签")]
        precondition(!allowsAutomaticRequest(background, profile: restored))
        profile.backgroundIndex = true
        precondition(allowsAutomaticRequest(background, profile: profile))
        profile.lightweight = nil
        precondition(!allowsAutomaticRequest(background, profile: profile))
        precondition(!allowsAutomaticRequest([question, row("[1] 笔记"), row("我的想法")], profile: profile))
        precondition(!allowsAutomaticRequest([task, row("提取待办", "photo")], profile: profile))
        print("通过模型目录、旧配置、9 项功能、两种请求格式和在线授权检查")
    }
}
