import Foundation

/// 登录方式（来自 GET /api/public/login-methods 的 methods 数组）
struct LoginMethod: Identifiable {
    let id = UUID()
    let platform: String       // wechat / feishu / google ...
    let instanceId: String?    // 额外主体的实例 id；默认主体为 nil
    let label: String          // 主体名（如「A公司」），默认主体为空

    /// 平台中文名（login-methods 不下发平台名，客户端本地映射）
    var platformName: String { LoginMethod.names[platform] ?? platform }

    /// 展示名：有主体名则「平台 · 主体名」
    var displayName: String { label.isEmpty ? platformName : "\(platformName) · \(label)" }

    /// 授权入口路径：/auth/<平台>[?inst=<实例id>]
    var authPath: String {
        var p = "/auth/\(platform)"
        if let inst = instanceId, !inst.isEmpty { p += "?inst=\(inst)" }
        return p
    }

    // 计算属性（非 static let）：static let 只初始化一次会把 L() 冻结在首次访问时的语言；
    // 用 var{...} 每次读都重算，语言切换后平台名随之更新。
    static var names: [String: String] { [
        "wechat": L("微信"), "wecom": L("企业微信"), "feishu": L("飞书"), "dingtalk": L("钉钉"),
        "douyin": L("抖音"), "kuaishou": L("快手"), "xiaohongshu": L("小红书"), "bilibili": L("哔哩哔哩"),
        "qq": "QQ", "google": "Google", "apple": "Apple", "github": "GitHub", "microsoft": "Microsoft"
    ] }

    static func from(_ dict: [String: Any]) -> LoginMethod? {
        guard let platform = dict["platform"] as? String else { return nil }
        let inst = dict["instance_id"] as? String
        let label = (dict["label"] as? String) ?? ""
        return LoginMethod(platform: platform, instanceId: inst, label: label)
    }
}
