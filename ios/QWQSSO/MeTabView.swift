import SwiftUI

/// 我的（原生）：资料 + 实名状态 + 切换系统 + 扫一扫 + 网页控制台（其余未原生化功能兜底）+ 退出。
struct MeTabView: View {
    @EnvironmentObject var state: AppState
    @State private var showSwitcher = false
    @State private var kycVerified = false
    @State private var kycText = L("未实名")
    @State private var orgs: [[String: Any]] = []   // 我所属的组织 + 组织内 UID（v3.5.32）
    @State private var pendingApprovals = 0          // 待批准的登录请求（App 审批式 2FA，v3.5.94）

    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack(spacing: 14) {
                        ZStack {
                            Circle().fill(Color.accentColor.opacity(0.15)).frame(width: 52, height: 52)
                            Text(String((state.meName.isEmpty ? "?" : state.meName).prefix(1)))
                                .font(.title3).bold().foregroundColor(.accentColor)
                        }
                        VStack(alignment: .leading, spacing: 3) {
                            Text(state.meName.isEmpty ? L("未命名") : state.meName).font(.headline)
                            if !state.meUid.isEmpty { Text(state.meUid).font(.caption).foregroundColor(.secondary) }
                            Text(state.domain).font(.caption2).foregroundColor(.secondary)
                        }
                    }.padding(.vertical, 4)
                }

                if pendingApprovals > 0 {
                    Section {
                        NavigationLink { LoginApprovalsView() } label: {
                            HStack {
                                Image(systemName: "person.badge.key.fill").foregroundColor(.orange)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(L("有 \(pendingApprovals) 个登录待批准")).font(.subheadline).bold()
                                    Text(L("去确认是否本人登录")).font(.caption).foregroundColor(.secondary)
                                }
                            }
                        }
                    }
                }

                Section(L("账号")) {
                    HStack {
                        Label(L("实名认证"), systemImage: kycVerified ? "checkmark.seal.fill" : "seal")
                            .foregroundColor(kycVerified ? .green : .primary)
                        Spacer()
                        Text(kycText).font(.caption).foregroundColor(.secondary)
                    }
                    NavigationLink { AccountSettingsView() } label: { Label(L("账号设定"), systemImage: "gearshape") }
                }

                if !orgs.isEmpty {
                    Section {
                        ForEach(orgs.indices, id: \.self) { i in
                            HStack {
                                Label((orgs[i]["name"] as? String) ?? L("组织"), systemImage: "building.2")
                                Spacer()
                                Text((orgs[i]["org_uid"] as? String) ?? "").font(.caption).foregroundColor(.secondary)
                            }
                        }
                    } header: { Text(L("我的组织")) } footer: { Text(L("右侧是你在该组织内的编号。到「应用」页左上角可按组织查看开放给你的应用。")) }
                }

                Section(L("功能")) {
                    NavigationLink { RealtimeConfirmView() } label: { Label(L("实时确认"), systemImage: "lock.rotation") }
                    NavigationLink { VaultView() } label: { Label(L("验证器 / 2FA 保管库"), systemImage: "key.horizontal") }
                    NavigationLink { MyDevicesView() } label: { Label(L("我的设备"), systemImage: "laptopcomputer.and.iphone") }
                    NavigationLink { PrintView() } label: { Label(L("打印"), systemImage: "printer") }
                    NavigationLink { ScannerView(onResult: handleScan) } label: { Label(L("扫一扫"), systemImage: "qrcode.viewfinder") }
                    NavigationLink { LoginLogsView() } label: { Label(L("登录日志"), systemImage: "list.bullet.rectangle") }
                    Button { showSwitcher = true } label: { Label(L("切换系统"), systemImage: "arrow.left.arrow.right.circle") }
                    Button { openAuthedWeb(base: state.baseURL, token: state.token, path: "/dashboard.html") } label: { Label(L("打开网页控制台"), systemImage: "safari") }
                    NavigationLink { AboutView() } label: { Label(L("关于 / 更新"), systemImage: "info.circle") }
                }

                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        Label(L("语言 / Language"), systemImage: "globe")
                        LangPicker()
                    }.padding(.vertical, 2)
                }

                Section {
                    Button(role: .destructive) { state.logoutCurrent() } label: {
                        Text(L("退出登录")).frame(maxWidth: .infinity)
                    }
                }
            }
            .navigationTitle(L("我的"))
            .task { await load() }
            .sheet(isPresented: $showSwitcher) { SystemSwitcherView() }
        }
    }

    private func handleScan(_ value: String) {
        if let url = URL(string: value), url.scheme == "qwqsso" { state.handleDeepLink(url) }
    }

    private func load() async {
        guard !state.token.isEmpty else { return }
        do {
            let u = try await state.api().meUser(token: state.token)
            let os = (try? await state.api().myOrgs(token: state.token)) ?? []
            let appr = (try? await state.api().pendingApprovals(token: state.token))?.count ?? 0
            await MainActor.run { orgs = os; pendingApprovals = appr }
            await MainActor.run {
                if let name = u["name"] as? String { state.setMe(name: name, uid: state.meUid.isEmpty ? uidOf(u) : state.meUid) }
                let verified = ((u["kyc_verified"] as? Int) ?? 0) == 1 || (u["kyc_verified"] as? Bool) == true
                kycVerified = verified
                if verified {
                    let nm = (u["kyc_name"] as? String) ?? ""
                    let tail = (u["kyc_id_tail"] as? String) ?? ""
                    kycText = L("已实名 ") + [nm, tail].filter { !$0.isEmpty }.joined(separator: " ")
                } else { kycText = L("未实名") }
            }
        } catch {
            await MainActor.run { state.logoutCurrent() }   // token 失效
        }
    }

    private func uidOf(_ u: [String: Any]) -> String {
        if let c = u["uid_code"] as? String, !c.isEmpty { return c }
        if let s = u["uid_seq"] as? Int { return String(format: "#%05d", s) }
        return ""
    }
}
