import SwiftUI

/// 登录后的原生主界面：底部分页。逐步把用户端功能原生化（先 首页/商城/我的）。
/// 切换语言时 RootView 用 .id(lang) 整树重建，tab 用 @AppStorage 持久化，重建后仍停在原 tab。
struct MainTabView: View {
    @AppStorage("sso_tab") private var tab = 0
    var body: some View {
        TabView(selection: $tab) {
            HomeTabView()
                .tabItem { Label(L("首页"), systemImage: "house") }.tag(0)
            ShopTabView()
                .tabItem { Label(L("积分商城"), systemImage: "bag") }.tag(1)
            MemoTabView()
                .tabItem { Label(L("备忘录"), systemImage: "note.text") }.tag(2)
            AppsTabView()
                .tabItem { Label(L("应用"), systemImage: "square.grid.2x2") }.tag(3)
            MeTabView()
                .tabItem { Label(L("我的"), systemImage: "person.crop.circle") }.tag(4)
        }
    }
}
