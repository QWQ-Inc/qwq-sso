import SwiftUI

struct CouponRef: Identifiable { let code: String; var id: String { code } }

/// 积分转账：收款 UID + 用户名 + 积分 + 登录密码确认。
struct PointsTransferView: View {
    @EnvironmentObject var state: AppState
    @Environment(\.dismiss) private var dismiss
    @State private var toUid = ""
    @State private var toName = ""
    @State private var amount = ""
    @State private var password = ""
    @State private var busy = false
    @State private var msg: String?

    var body: some View {
        Form {
            Section(L("收款方")) {
                TextField(L("对方 UID（如 00042）"), text: $toUid).keyboardType(.numbersAndPunctuation)
                TextField(L("对方 用户名"), text: $toName)
            }
            Section(L("金额与确认")) {
                TextField(L("转账积分"), text: $amount).keyboardType(.numberPad)
                SecureField(L("登录密码"), text: $password)
            }
            Section {
                Button(busy ? L("提交中…") : L("确认转账")) { submit() }
                    .disabled(busy || toUid.isEmpty || toName.isEmpty || amount.isEmpty || password.isEmpty)
            }
            if let msg = msg { Text(msg).font(.footnote).foregroundColor(.secondary) }
        }
        .navigationTitle(L("积分转账")).navigationBarTitleDisplayMode(.inline)
    }

    private func submit() {
        guard let amt = Int(amount), amt > 0 else { msg = L("积分需为正整数"); return }
        busy = true; msg = nil
        Task {
            do {
                let r = try await state.api().pointsTransfer(toUid: toUid.trimmingCharacters(in: .whitespaces), toName: toName.trimmingCharacters(in: .whitespaces), amount: amt, password: password, token: state.token)
                let remain = (r["remain"] as? Int).map { L("，剩余 \($0)") } ?? ""
                await MainActor.run { busy = false; msg = L("转账成功\(remain)"); toUid = ""; toName = ""; amount = ""; password = "" }
            } catch { await MainActor.run { busy = false; msg = error.localizedDescription } }
        }
    }
}

/// 转让兑换券：收件 UID + 用户名 + 密码。
struct CouponTransferView: View {
    let code: String
    @EnvironmentObject var state: AppState
    @Environment(\.dismiss) private var dismiss
    @State private var toUid = ""
    @State private var toName = ""
    @State private var password = ""
    @State private var busy = false
    @State private var msg: String?

    var body: some View {
        NavigationStack {
            Form {
                Section(L("收件人")) {
                    TextField(L("对方 UID"), text: $toUid).keyboardType(.numbersAndPunctuation)
                    TextField(L("对方 用户名"), text: $toName)
                }
                Section(L("确认")) { SecureField(L("登录密码"), text: $password) }
                Section {
                    Button(busy ? L("提交中…") : L("确认转让")) { submit() }
                        .disabled(busy || toUid.isEmpty || toName.isEmpty || password.isEmpty)
                }
                if let msg = msg { Text(msg).font(.footnote).foregroundColor(.red) }
            }
            .navigationTitle(L("转让兑换券")).navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .navigationBarLeading) { Button(L("取消")) { dismiss() } } }
        }
    }

    private func submit() {
        busy = true; msg = nil
        Task {
            do {
                try await state.api().couponTransfer(code: code, toUid: toUid.trimmingCharacters(in: .whitespaces), toName: toName.trimmingCharacters(in: .whitespaces), password: password, token: state.token)
                await MainActor.run { busy = false; dismiss() }
            } catch { await MainActor.run { busy = false; msg = error.localizedDescription } }
        }
    }
}

/// 兑换记录
struct ShopRecordsView: View {
    @EnvironmentObject var state: AppState
    @State private var records: [[String: Any]] = []
    var body: some View {
        List {
            if records.isEmpty { Text(L("暂无兑换记录")).foregroundColor(.secondary) }
            ForEach(records.indices, id: \.self) { i in
                let r = records[i]
                VStack(alignment: .leading, spacing: 3) {
                    Text((r["goods_name"] as? String) ?? L("商品")).font(.subheadline)
                    HStack {
                        if let c = r["cost"] as? Int { Text(L("-\(c) 积分")).font(.caption).foregroundColor(.secondary) }
                        Spacer()
                        Text(fmt(r["created_at"] as? String)).font(.caption2).foregroundColor(.secondary)
                    }
                }
            }
        }
        .navigationTitle(L("兑换记录")).navigationBarTitleDisplayMode(.inline)
        .task { records = (try? await state.api().shopRecords(token: state.token)) ?? [] }
    }
    private func fmt(_ s: String?) -> String { (s ?? "").replacingOccurrences(of: "T", with: " ").replacingOccurrences(of: "Z", with: "") }
}

/// 积分明细
struct PointsLogView: View {
    @EnvironmentObject var state: AppState
    @State private var logs: [[String: Any]] = []
    var body: some View {
        List {
            if logs.isEmpty { Text(L("暂无积分记录")).foregroundColor(.secondary) }
            ForEach(logs.indices, id: \.self) { i in
                let l = logs[i]
                let delta = (l["delta"] as? Int) ?? (l["change"] as? Int) ?? 0
                HStack {
                    VStack(alignment: .leading, spacing: 3) {
                        Text((l["reason"] as? String) ?? (l["note"] as? String) ?? L("积分变动")).font(.subheadline)
                        Text(fmt(l["created_at"] as? String)).font(.caption2).foregroundColor(.secondary)
                    }
                    Spacer()
                    Text(delta >= 0 ? "+\(delta)" : "\(delta)")
                        .font(.subheadline).bold()
                        .foregroundColor(delta >= 0 ? .green : .red)
                }
            }
        }
        .navigationTitle(L("积分明细")).navigationBarTitleDisplayMode(.inline)
        .task { logs = (try? await state.api().pointsLog(token: state.token)) ?? [] }
    }
    private func fmt(_ s: String?) -> String { (s ?? "").replacingOccurrences(of: "T", with: " ").replacingOccurrences(of: "Z", with: "") }
}

/// 积分排行（管理员关闭时入口不显示；接口 403 时提示）
struct LeaderboardView: View {
    @EnvironmentObject var state: AppState
    @State private var list: [[String: Any]] = []
    @State private var me: [String: Any]?
    @State private var size = 50
    @State private var total = 0
    @State private var error: String?
    var body: some View {
        List {
            if let e = error { Text(e).foregroundColor(.secondary) }
            if let m = me {
                Section {
                    HStack {
                        Text(L("我的名次")).font(.subheadline)
                        Spacer()
                        Text(L("第 \((m["rank"] as? Int) ?? 0) 名 · \((m["points"] as? Int) ?? 0) 积分")).font(.subheadline).bold()
                    }
                }
            }
            Section(L("前 \(size) 名（共 \(total) 人）")) {
                if list.isEmpty && error == nil { Text(L("暂无数据")).foregroundColor(.secondary) }
                ForEach(list.indices, id: \.self) { i in
                    let r = list[i]
                    let rank = (r["rank"] as? Int) ?? (i + 1)
                    let mine = (r["me"] as? Bool) == true
                    HStack(spacing: 12) {
                        Text(rank == 1 ? "🥇" : rank == 2 ? "🥈" : rank == 3 ? "🥉" : "\(rank)")
                            .font(rank <= 3 ? .title3 : .subheadline).frame(width: 34)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(((r["name"] as? String) ?? "—") + (mine ? L("（我）") : "")).font(.subheadline).bold(mine)
                            Text(uidText(r)).font(.caption2).foregroundColor(.secondary)
                        }
                        Spacer()
                        Text("\((r["points"] as? Int) ?? 0)").font(.subheadline.monospacedDigit()).bold()
                    }
                    .listRowBackground(mine ? Color.accentColor.opacity(0.12) : nil)
                }
            }
        }
        .navigationTitle(L("积分排行")).navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
    }
    private func uidText(_ r: [String: Any]) -> String {
        if let c = r["uid_code"] as? String, !c.isEmpty { return c }
        let seq = (r["uid_seq"] as? Int) ?? 0
        return "#" + String(format: "%05d", seq)
    }
    private func load() async {
        do {
            let j = try await state.api().leaderboard(token: state.token)
            await MainActor.run {
                list = (j["list"] as? [[String: Any]]) ?? []
                me = j["me"] as? [String: Any]
                size = (j["size"] as? Int) ?? 50
                total = (j["total"] as? Int) ?? 0
                error = nil
            }
        } catch {
            await MainActor.run { self.error = (error as? APIError)?.message ?? error.localizedDescription }
        }
    }
}
