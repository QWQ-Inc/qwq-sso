import SwiftUI

/// 账号设定（原生）：改邮箱/手机、两步验证；Passkey/更多绑定走网页（原生需 Associated Domains）。
struct AccountSettingsView: View {
    @EnvironmentObject var state: AppState
    @State private var twofaEnabled = false
    @State private var appEnabled = false
    @State private var realtimeEnabled = false
    @State private var recoveryLeft = 0
    @State private var showDisable = false
    @State private var disableCode = ""
    @State private var passkeySiteOn = true
    @State private var err: String?

    var body: some View {
        List {
            Section(L("登录方式绑定")) {
                NavigationLink { ContactChangeView(kind: .email) } label: { Label(L("修改邮箱"), systemImage: "envelope") }
                NavigationLink { ContactChangeView(kind: .phone) } label: { Label(L("修改手机号"), systemImage: "phone") }
            }

            Section(L("两步验证 (2FA)")) {
                HStack {
                    Label(L("状态"), systemImage: twofaEnabled ? "lock.shield.fill" : "lock.shield")
                        .foregroundColor(twofaEnabled ? .green : .primary)
                    Spacer()
                    Text(twofaEnabled ? L("已开启") : L("未开启")).font(.caption).foregroundColor(.secondary)
                }
                if twofaEnabled {
                    Text(L("剩余恢复码：\(recoveryLeft)")).font(.caption).foregroundColor(.secondary)
                    Button(role: .destructive) { showDisable = true } label: { Text(L("关闭两步验证")) }
                } else {
                    NavigationLink { TwoFASetupView(onDone: { Task { await loadTwofa() } }) } label: {
                        Label(L("开启两步验证"), systemImage: "plus.shield")
                    }
                }
            }

            if twofaEnabled {
                Section {
                    Toggle(isOn: Binding(get: { appEnabled }, set: { v in setApp2fa(v) })) {
                        Label(L("App 审批登录"), systemImage: "iphone.and.arrow.forward")
                    }
                    NavigationLink { LoginApprovalsView() } label: { Label(L("登录审批请求"), systemImage: "checkmark.shield") }
                } header: { Text(L("App 审批式 2FA")) } footer: {
                    Text(L("开启后,登录时本机 App 会弹「批准/拒绝」,点批准即可登录,不用手输动态码(仍可回退动态码/恢复码)。"))
                }

                Section {
                    Toggle(isOn: Binding(get: { realtimeEnabled }, set: { v in setRealtime(v) })) {
                        Label(L("App 实时确认码"), systemImage: "number.circle")
                    }
                    if realtimeEnabled {
                        NavigationLink { RealtimeConfirmView() } label: { Label(L("实时确认（获取确认码）"), systemImage: "lock.rotation") }
                    }
                } header: { Text(L("App 实时确认码")) } footer: {
                    Text(L("服务端实时下发的滚动验证码,只在打开「实时确认」时显示;在本站登录二段或第三方应用/门户输入即可完成双重验证(与 TOTP 不同,离线不可用、可随时轮换)。"))
                }
            }

            Section(L("其它")) {
                Button { openAuthedWeb(base: state.baseURL, token: state.token, path: "/dashboard.html") } label: {
                    Label(passkeySiteOn ? L("Passkey / 更多设置（浏览器打开）") : L("更多设置（浏览器打开）"), systemImage: "key")
                }
                Text(passkeySiteOn ? L("Passkey 绑定、绑定第三方账号等在浏览器里完成（Passkey 需真 Safari）。") : L("绑定第三方账号等在浏览器里完成。本站已关闭 Passkey 登录。"))
                    .font(.caption2).foregroundColor(.secondary)
            }

            if let err = err { Text(err).foregroundColor(.red).font(.footnote) }
        }
        .navigationTitle(L("账号设定"))
        .task { await loadTwofa(); await loadPolicy() }
        .alert(L("关闭两步验证"), isPresented: $showDisable) {
            TextField(L("动态验证码"), text: $disableCode).keyboardType(.numberPad)
            Button(L("确认关闭"), role: .destructive) { doDisable() }
            Button(L("取消"), role: .cancel) { disableCode = "" }
        } message: { Text(L("请输入当前 2FA 动态验证码以确认关闭")) }
    }

    private func loadTwofa() async {
        if let s = try? await state.api().twofaStatus(token: state.token) {
            await MainActor.run { twofaEnabled = s.enabled; appEnabled = s.appEnabled; realtimeEnabled = s.realtimeEnabled; recoveryLeft = s.recoveryLeft }
        }
    }
    /// 读取全站 Passkey 开关（v3.5.161：关了则账号设定不再提 Passkey）
    private func loadPolicy() async {
        if let u = try? await state.api().meUser(token: state.token) {
            await MainActor.run { passkeySiteOn = (u["passkey_enabled"] as? Bool) ?? true }
        }
    }
    private func setApp2fa(_ v: Bool) {
        err = nil
        Task {
            do {
                let r = try await state.api().twofaAppToggle(enable: v, token: state.token)
                await MainActor.run { appEnabled = r }
            } catch { await MainActor.run { err = error.localizedDescription }; await loadTwofa() }
        }
    }
    private func setRealtime(_ v: Bool) {
        err = nil
        Task {
            do {
                let r = try await state.api().twofaRealtimeToggle(enable: v, token: state.token)
                await MainActor.run { realtimeEnabled = r }
            } catch { await MainActor.run { err = error.localizedDescription }; await loadTwofa() }
        }
    }
    private func doDisable() {
        let code = disableCode; disableCode = ""; err = nil
        Task {
            do { try await state.api().twofaDisable(code: code, token: state.token); await loadTwofa() }
            catch { await MainActor.run { err = error.localizedDescription } }
        }
    }
}

/// 修改邮箱 / 手机号（验证新地址所有权）
struct ContactChangeView: View {
    enum Kind { case email, phone
        var t: String { self == .email ? "email" : "phone" }
        var name: String { self == .email ? L("邮箱") : L("手机号") }
    }
    let kind: Kind
    @EnvironmentObject var state: AppState
    @Environment(\.dismiss) private var dismiss
    @State private var value = ""
    @State private var code = ""
    @State private var sent = false
    @State private var busy = false
    @State private var msg: String?

    var body: some View {
        Form {
            Section(L("新\(kind.name)")) {
                TextField(L("新的\(kind.name)"), text: $value)
                    .autocorrectionDisabled(true).textInputAutocapitalization(.never)
                    .keyboardType(kind == .email ? .emailAddress : .phonePad)
                HStack {
                    TextField(L("验证码"), text: $code).keyboardType(.numberPad)
                    Button(sent ? L("重发") : L("获取验证码")) { send() }.disabled(busy || value.isEmpty)
                }
            }
            Section {
                Button(L("确认修改")) { verify() }.disabled(busy || value.isEmpty || code.isEmpty)
            }
            if let msg = msg { Text(msg).font(.footnote).foregroundColor(.secondary) }
        }
        .navigationTitle(L("修改\(kind.name)"))
        .navigationBarTitleDisplayMode(.inline)
    }

    private func send() {
        busy = true; msg = nil
        Task {
            do { try await state.api().contactSendCode(type: kind.t, value: value, token: state.token)
                await MainActor.run { sent = true; busy = false; msg = L("验证码已发送到新\(kind.name)") }
            } catch { await MainActor.run { busy = false; msg = error.localizedDescription } }
        }
    }
    private func verify() {
        busy = true; msg = nil
        Task {
            do { try await state.api().contactVerify(type: kind.t, value: value, code: code, token: state.token)
                await MainActor.run { busy = false; dismiss() }
            } catch { await MainActor.run { busy = false; msg = error.localizedDescription } }
        }
    }
}

/// 开启两步验证：出密钥/otpauth → 录入验证器 → 校验一次动态码 → 展示恢复码
struct TwoFASetupView: View {
    var onDone: () -> Void
    @EnvironmentObject var state: AppState
    @Environment(\.dismiss) private var dismiss
    @State private var secret = ""
    @State private var otpauth = ""
    @State private var code = ""
    @State private var busy = false
    @State private var recovery: [String] = []
    @State private var err: String?

    var body: some View {
        Form {
            if recovery.isEmpty {
                Section(L("1. 添加到验证器 App")) {
                    if secret.isEmpty {
                        Button(L("生成密钥")) { setup() }.disabled(busy)
                    } else {
                        Text(L("密钥")).font(.caption).foregroundColor(.secondary)
                        Text(secret).font(.system(.body, design: .monospaced)).textSelection(.enabled)
                        if let u = URL(string: otpauth) {
                            Link(L("在验证器中打开"), destination: u)
                        }
                        Text(L("在 Google Authenticator / Authy 等里手动录入密钥，或点上面的链接一键添加。"))
                            .font(.caption2).foregroundColor(.secondary)
                    }
                }
                if !secret.isEmpty {
                    Section(L("2. 输入动态码确认")) {
                        TextField(L("6 位动态验证码"), text: $code).keyboardType(.numberPad)
                        Button(L("开启")) { enable() }.disabled(busy || code.count < 6)
                    }
                }
            } else {
                Section(L("已开启！请保存恢复码（仅显示一次）")) {
                    ForEach(recovery, id: \.self) { c in
                        Text(c).font(.system(.body, design: .monospaced)).textSelection(.enabled)
                    }
                    Button(L("完成")) { onDone(); dismiss() }
                }
            }
            if let err = err { Text(err).foregroundColor(.red).font(.footnote) }
        }
        .navigationTitle(L("开启两步验证"))
        .navigationBarTitleDisplayMode(.inline)
    }

    private func setup() {
        busy = true; err = nil
        Task {
            do { let s = try await state.api().twofaSetup(token: state.token)
                await MainActor.run { secret = s.secret; otpauth = s.otpauth; busy = false }
            } catch { await MainActor.run { busy = false; err = error.localizedDescription } }
        }
    }
    private func enable() {
        busy = true; err = nil
        Task {
            do { let codes = try await state.api().twofaEnable(secret: secret, code: code, token: state.token)
                await MainActor.run { recovery = codes; busy = false }
            } catch { await MainActor.run { busy = false; err = error.localizedDescription } }
        }
    }
}
