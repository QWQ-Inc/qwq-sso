import SwiftUI

/// 填写「所属网域」。首屏（第一个系统）或从「切换系统」里「添加系统」都用它。
struct DomainEntryView: View {
    var asSheet: Bool = false            // true = 作为「添加系统」弹窗（带取消）
    @EnvironmentObject var state: AppState
    @Environment(\.dismiss) private var dismiss
    @State private var input: String = ""
    @State private var loading = false
    @State private var error: String?

    var body: some View {
        VStack(spacing: 22) {
            if asSheet {
                HStack {
                    Button(L("取消")) { state.showAddSystem = false }
                    Spacer()
                }
            }
            Spacer()
            VStack(spacing: 8) {
                Image(systemName: "lock.shield")
                    .font(.system(size: 52))
                    .foregroundColor(.accentColor)
                Text(L("QWQ 统一账号"))
                    .font(.title2).bold()
                Text(L("请输入你所属的网域，加载对应的登录方式"))
                    .font(.footnote)
                    .foregroundColor(.secondary)
                    .multilineTextAlignment(.center)
            }

            VStack(alignment: .leading, spacing: 6) {
                Text(L("所属网域")).font(.caption).foregroundColor(.secondary)
                TextField(L("如 qwqsso.zeabur.app"), text: $input)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled(true)
                    .keyboardType(.URL)
                    .padding(12)
                    .background(Color(.secondarySystemBackground))
                    .cornerRadius(10)
            }

            if let error = error {
                Text(error).font(.footnote).foregroundColor(.red)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }

            Button(action: submit) {
                HStack {
                    if loading { ProgressView().tint(.white) }
                    Text(loading ? L("连接中…") : L("继续"))
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 13)
                .background(input.trimmingCharacters(in: .whitespaces).isEmpty ? Color.gray : Color.accentColor)
                .foregroundColor(.white)
                .cornerRadius(10)
            }
            .disabled(loading || input.trimmingCharacters(in: .whitespaces).isEmpty)

            Spacer()
            Text("Powered by QWQ SSO")
                .font(.caption2).foregroundColor(.secondary)
        }
        .padding(24)
    }

    private func submit() {
        error = nil
        loading = true
        let base = AppState.normalizeBase(input)
        Task {
            do {
                let methods = try await APIClient(base: base).loginMethods()
                await MainActor.run {
                    state.addSystem(domain: input)
                    state.methods = methods
                    loading = false
                    if asSheet { state.showAddSystem = false }
                }
            } catch {
                await MainActor.run {
                    self.error = L("无法连接该网域：\(error.localizedDescription)")
                    loading = false
                }
            }
        }
    }
}
