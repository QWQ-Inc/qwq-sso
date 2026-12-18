/* QWQ SSO 多语言 i18n（v3.5.147 起）
 * 设计：key = 简体中文串本身。简中=原样；繁体=简→繁转换表(+台港用词覆盖)自动生成；英文=逐条字典。
 * 静态 HTML 用 applyI18n(root) 遍历翻译文本节点与 placeholder/title/aria-label/按钮 value；
 * 动态 JS 文案用 window.t('简中串', {占位})。标 data-i18n-skip 的子树(用户数据/代码)一律不翻。
 * 各页共用：login.html / dashboard.html / 其它页 <script src="/i18n.js"></script>
 */
(function () {
  'use strict';

  // ---- 语言状态 ----
  var LANGS = ['zh-CN', 'zh-TW', 'en'];
  function guessLang() {
    try {
      var saved = localStorage.getItem('sso_lang');
      if (saved && LANGS.indexOf(saved) >= 0) return saved;
    } catch (_) {}
    var n = (navigator.language || navigator.userLanguage || 'zh-CN').toLowerCase();
    if (n.indexOf('zh') === 0) {
      if (n.indexOf('tw') >= 0 || n.indexOf('hk') >= 0 || n.indexOf('mo') >= 0 || n.indexOf('hant') >= 0) return 'zh-TW';
      return 'zh-CN';
    }
    if (n.indexOf('en') === 0) return 'en';
    return 'zh-CN';
  }
  var LANG = guessLang();
  function getLang() { return LANG; }
  function setLang(l) {
    if (LANGS.indexOf(l) < 0) return;
    LANG = l;
    try { localStorage.setItem('sso_lang', l); } catch (_) {}
    try { document.documentElement.setAttribute('lang', l === 'en' ? 'en' : (l === 'zh-TW' ? 'zh-TW' : 'zh-CN')); } catch (_) {}
    applyI18n(document.body);
    updateSwitchers();
    try { window.dispatchEvent(new CustomEvent('langchange', { detail: { lang: l } })); } catch (_) {}
  }

  // ---- 简→繁 转换 ----
  // 只收录【简繁不同形】的字；同形字不收录，原样透出即正确。空格分隔的「简繁」二字对，自对齐、不会错位。
  var S2T_PAIRS =
    '万萬 与與 专專 业業 丛叢 东東 丝絲 丢丟 两兩 严嚴 个個 丰豐 临臨 为為 丽麗 举舉 乂' + /* 占位保证可读 */ ''
    + ' 么麼 义義 乌烏 乐樂 乔喬 习習 乡鄉 书書 买買 乱亂 争爭 于於 亏虧 云雲 亘亙 亚亞 产產 亩畝 亲親 亿億'
    + ' 仅僅 从從 仑侖 仓倉 仪儀 们們 价價 众眾 优優 会會 伛傴 伞傘 伟偉 传傳 伤傷 伦倫 伧傖 伪偽 伫佇 体體'
    + ' 余餘 佣傭 佥僉 侠俠 侣侶 侦偵 侧側 侨僑 侩儈 侪儕 侬儂 俣俁 俦儔 俨儼 俩倆 俪儷 俫倈 俭儉 修修 俯俯'
    + ' 倾傾 偬傯 偻僂 债債 倾傾 偾僨 偿償 傥儻 傧儐 储儲 傩儺 儿兒 兑兌 兖兗 党黨 兰蘭 关關 兴興 兹茲 养養'
    + ' 兽獸 冁囅 内內 冈岡 册冊 写寫 军軍 农農 冯馮 冲衝 决決 况況 冻凍 净淨 凄淒 准準 凇凇 凉涼 减減 凑湊'
    + ' 凛凜 几幾 凤鳳 凫鳧 凭憑 凯凱 击擊 凼氹 凿鑿 刍芻 划劃 刘劉 则則 刚剛 创創 删刪 别別 刬剗 刭剄 刹剎'
    + ' 刽劊 刿劌 剀剴 剂劑 剐剮 剑劍 剥剝 剧劇 劝勸 办辦 务務 劢勱 动動 励勵 劲勁 劳勞 势勢 勋勛 勚勩 匀勻'
    + ' 匦匭 匮匱 区區 医醫 华華 协協 单單 卖賣 卜蔔 卢盧 卤鹵 卧臥 卫衛 却卻 卺巹 厂廠 厅廳 历歷 厉厲 压壓'
    + ' 厌厭 厍厙 厕廁 厢廂 厣厴 厦廈 厨廚 厩廄 厮廝 县縣 叁參 参參 双雙 发發 变變 叙敘 叠疊 叶葉 号號 叹嘆'
    + ' 叽嘰 吁籲 吓嚇 吕呂 吗嗎 吣唚 吨噸 听聽 启啟 吴吳 呒嘸 呓囈 呕嘔 呖嚦 呗唄 员員 呙咼 呛嗆 呜嗚 咏詠'
    + ' 咙嚨 咛嚀 咝噝 响響 哑啞 哒噠 哓嘵 哔嗶 哕噦 哗嘩 哙噲 哜嚌 哝噥 哟喲 唛嘜 唝嗊 唠嘮 唡啢 唢嗩 唤喚'
    + ' 啧嘖 啬嗇 啭囀 啮嚙 啴嘽 啸嘯 喷噴 喽嘍 喾嚳 嗫囁 嗳噯 嘘噓 嘤嚶 嘱囑 噜嚕 嚣囂 园園 囱囪 围圍 囵圇'
    + ' 国國 图圖 圆圓 圣聖 圹壙 场場 坂阪 坏壞 块塊 坚堅 坛壇 坜壢 坝壩 坞塢 坟墳 坠墜 垄壟 垅壠 垆壚 垒壘'
    + ' 垦墾 垩堊 垫墊 垭埡 垲塏 垴堖 埘塒 埙塤 埚堝 堑塹 堕墮 墙牆 壮壯 声聲 壳殼 壶壺 壸壼 处處 备備 复復'
    + ' 够夠 头頭 夸誇 夹夾 夺奪 奁奩 奂奐 奋奮 奖獎 奥奧 妆妝 妇婦 妈媽 妩嫵 妪嫗 妫媯 姗姍 姹奼 娅婭 娆嬈'
    + ' 娇嬌 娈孌 娱娛 娲媧 娴嫻 婳嫿 婴嬰 婵嬋 婶嬸 媪媼 嫒嬡 嫔嬪 嫦嫦 嫱嬙 嬷嬤 孙孫 学學 孪孿 宁寧 宝寶'
    + ' 实實 宠寵 审審 宪憲 宫宮 宽寬 宾賓 寝寢 对對 寻尋 导導 寿壽 将將 尔爾 尘塵 尝嘗 尧堯 尴尷 尸屍 尽盡'
    + ' 层層 屃屓 屉屜 届屆 属屬 屡屢 屦屨 屿嶼 岁歲 岂豈 岖嶇 岗崗 岘峴 岚嵐 岛島 岭嶺 岽崠 岩巖 岿巋 峄嶧'
    + ' 峰峰 峡峽 峣嶢 峤嶠 峥崢 峦巒 崂嶗 崃崍 崄嶮 崭嶄 嵘嶸 嵚嶔 嵝嶁 巅巔 巩鞏 巯巰 币幣 帅帥 师師 帏幃'
    + ' 帐帳 帜幟 带帶 帧幀 帮幫 帱幬 帻幘 帼幗 幂冪 并並 幞幞 广廣 庄莊 庆慶 庐廬 庑廡 库庫 应應 庙廟 庚庚'
    + ' 庞龐 废廢 廪廩 开開 异異 弃棄 弑弒 张張 弥彌 弪弳 弯彎 弹彈 强強 归歸 当當 录錄 彟彠 彦彥 彩彩 彻徹'
    + ' 征征 径徑 徕徠 御御 忆憶 忏懺 忧憂 忾愾 怀懷 态態 怂慫 怃憮 怄慪 怅悵 怆愴 怜憐 总總 怼懟 怿懌 恳懇'
    + ' 恶惡 恸慟 恹懨 恺愷 恻惻 恼惱 恽惲 悦悅 悫愨 悬懸 悭慳 悯憫 惊驚 惧懼 惨慘 惩懲 惫憊 惬愜 惭慚 惮憚'
    + ' 惯慣 愠慍 愤憤 愦憒 慑懾 懑懣 懒懶 懔懍 戆戇 戋戔 戏戲 戗戧 战戰 戬戩 户戶 扑撲 执執 扩擴 扪捫 扫掃'
    + ' 扬揚 扰擾 抚撫 抛拋 抟摶 抠摳 抡掄 抢搶 护護 报報 担擔 拟擬 拢攏 拣揀 拥擁 拦攔 拧擰 拨撥 择擇 挂掛'
    + ' 挚摯 挛攣 挜掗 挝撾 挞撻 挟挾 挠撓 挡擋 挢撟 挣掙 挤擠 挥揮 挦撏 捞撈 损損 捡撿 换換 捣搗 据據 掳擄'
    + ' 掴摑 掷擲 掸撢 掺摻 揽攬 揿撳 搀攙 搁擱 搂摟 搅攪 携攜 摄攝 摅攄 摆擺 摇搖 摈擯 摊攤 撄攖 �module撑撐'
    + ' 撵攆 撷擷 撸擼 撺攛 擞擻 攒攢 敌敵 敛斂 数數 斋齋 斓斕 斗鬥 斩斬 断斷 无無 旧舊 时時 旷曠 旸暘 昙曇'
    + ' 昼晝 昽曨 显顯 晋晉 晒曬 晓曉 晔曄 晕暈 晖暉 暂暫 暧曖 术術 机機 杀殺 杂雜 权權 杆桿 条條 来來 杨楊'
    + ' 杩榪 杰傑 松鬆 板闆 极極 构構 枞樅 枢樞 枣棗 枥櫪 枧梘 枨棖 枪槍 枫楓 枭梟 柜櫃 柠檸 柽檉 栀梔 栅柵'
    + ' 标標 栈棧 栉櫛 栊櫳 栋棟 栌櫨 栎櫟 栏欄 树樹 栖棲 样樣 栾欒 桊桊 桠椏 桡橈 桢楨 档檔 桤榿 桥橋 桦樺'
    + ' 桧檜 桨槳 桩樁 梦夢 检檢 棂欞 椟櫝 椠槧 椤欏 椭橢 楼樓 榄欖 榇櫬 榈櫚 榉櫸 槚檟 槛檻 槟檳 槠櫧 横橫'
    + ' 樯檣 樱櫻 橥櫫 橱櫥 橹櫓 橼櫞 檐簷 檩檁 欢歡 欤歟 欧歐 歼殲 殁歿 殇殤 残殘 殒殞 殓殮 殚殫 殡殯 殴毆'
    + ' 毁毀 毂轂 毕畢 毙斃 毡氈 毵毿 氇氌 气氣 氢氫 氩氬 氲氳 汇匯 汉漢 污汙 汤湯 汹洶 沟溝 没沒 沣灃 沤漚'
    + ' 沥瀝 沦淪 沧滄 沨渢 沩溈 沪滬 泞濘 泪淚 泶澩 泷瀧 泸瀘 泺濼 泼潑 泽澤 泾涇 洁潔 洒灑 洼窪 浃浹 浅淺'
    + ' 浆漿 浇澆 浈湞 浊濁 测測 浍澮 济濟 浏瀏 浑渾 浒滸 浓濃 浔潯 涛濤 涝澇 涞淶 涟漣 涠潿 涡渦 涣渙 涤滌'
    + ' 润潤 涧澗 涨漲 涩澀 淀澱 渊淵 渌淥 渍漬 渎瀆 渐漸 渑澠 渔漁 渖瀋 温溫 游遊 湾灣 湿濕 溃潰 溅濺 溆漵'
    + ' 滗潷 滚滾 滞滯 滟灩 滠灄 满滿 滢瀅 滤濾 滥濫 滦灤 滨濱 滩灘 滪澦 漤灠 潆瀠 潇瀟 潋瀲 潍濰 潜潛 潴瀦'
    + ' 澜瀾 濑瀨 濒瀕 灏灝 灭滅 灯燈 灵靈 灾災 灿燦 炀煬 炉爐 炖燉 炜煒 炝熗 点點 炼煉 炽熾 烁爍 烂爛 烃烴'
    + ' 烛燭 烟煙 烦煩 烧燒 烨燁 烩燴 烫燙 烬燼 热熱 焕煥 焖燜 焘燾 煅煅 煺煺 熏熏 爱愛 爷爺 牍牘 牦犛 牵牽'
    + ' 牺犧 犊犢 状狀 犷獷 犸獁 犹猶 狈狽 狰猙 狱獄 狲猻 猃獫 猕獼 猡玀 猪豬 猫貓 献獻 獭獺 玑璣 玚瑒 玛瑪'
    + ' 玮瑋 环環 现現 玱瑲 玺璽 珐琺 珑瓏 珲琿 琏璉 琐瑣 琼瓊 瑶瑤 瑷璦 璎瓔 瓒瓚 瓯甌 电電 画畫 畅暢 畴疇'
    + ' 疖癤 疗療 疟瘧 疠癘 疡瘍 疬癧 疮瘡 疯瘋 疱皰 疴痾 痈癰 痉痙 痒癢 痖瘂 痨癆 痪瘓 痫癇 瘅癉 瘆瘮 瘗瘞'
    + ' 瘘瘺 瘪癟 瘪癟 瘫癱 瘾癮 瘿癭 癞癩 癣癬 癫癲 皑皚 皱皺 皲皸 盏盞 盐鹽 监監 盖蓋 盗盜 盘盤 眍瞘 眦眥'
    + ' 眬矓 着著 睁睜 睐睞 睑瞼 瞆瞶 瞒瞞 瞩矚 矫矯 矶磯 矾礬 矿礦 砀碭 码碼 砖磚 砗硨 砚硯 砜碸 砺礪 砻礱'
    + ' 砾礫 础礎 硁硜 硕碩 硖硤 硗磽 硙磑 确確 碍礙 碛磧 碜磣 碱鹼 磙磙 礼禮 祎禕 祢禰 祯禎 祷禱 祸禍 禀稟'
    + ' 禄祿 禅禪 离離 秃禿 秆稈 种種 秘祕 积積 称稱 秸稭 移移 秽穢 稆穭 税稅 稣穌 稳穩 穑穡 穷窮 窃竊 窍竅'
    + ' 窎窵 窑窯 窜竄 窝窩 窥窺 窭窶 竖豎 竞競 笃篤 笋筍 笔筆 笕筧 笺箋 笼籠 笾籩 筚篳 筛篩 筜簹 筝箏 筹籌'
    + ' 筼篔 签簽 简簡 箓籙 箦簀 箧篋 箨籜 箩籮 箪簞 箫簫 篑簣 篓簍 篮籃 篱籬 簖籪 籁籟 籴糴 类類 籼秈 粜糶'
    + ' 粝糲 粤粵 粪糞 粮糧 糁糝 糇餱 紧緊 絷縶 纟糸 纠糾 纡紆 红紅 纣紂 纤纖 纥紇 约約 级級 纨紈 纩纊 纪紀'
    + ' 纫紉 纬緯 纭紜 纮紘 纯純 纰紕 纱紗 纲綱 纳納 纴紝 纵縱 纶綸 纷紛 纸紙 纹紋 纺紡 纻紵 纽紐 纾紓 线線'
    + ' 绀紺 绁絏 绂紱 练練 组組 绅紳 细細 织織 终終 绉縐 绊絆 绋紼 绌絀 绍紹 绎繹 经經 绐紿 绑綁 绒絨 结結'
    + ' 绔絝 绕繞 绖絰 绗絎 绘繪 给給 绚絢 绛絳 络絡 绝絕 绞絞 统統 绠綆 绡綃 绢絹 绣繡 绤綌 绥綏 绦絛 继繼'
    + ' 绨綈 绩績 绪緒 绫綾 绬緓 续續 绮綺 绯緋 绰綽 绱緔 绲緄 绳繩 维維 绵綿 绶綬 绷繃 绸綢 绹綯 绺綹 绻綣'
    + ' 综綜 绽綻 绾綰 绿綠 缀綴 缁緇 缂緙 缃緗 缄緘 缅緬 缆纜 缇緹 缈緲 缉緝 缊縕 缋繢 缌緦 缍綖 缎緞 缏緶'
    + ' 缐線 缑緱 缒縋 缓緩 缔締 缕縷 编編 缗緡 缘緣 缙縉 缚縛 缛縟 缜縝 缝縫 缞縗 缟縞 缠纏 缡縭 缢縊 缣縑'
    + ' 缤繽 缥縹 缦縵 缧縲 缨纓 缩縮 缪繆 缫繅 缬纈 缭繚 缮繕 缯繒 缰韁 缱繾 缲繰 缳繯 缴繳 缵纘 罂罌 网網'
    + ' 罗羅 罚罰 罢罷 罴羆 羁羈 羟羥 翘翹 耢耮 耧耬 耸聳 耻恥 聂聶 聃聃 聋聾 职職 聍聹 联聯 聩聵 聪聰 肃肅'
    + ' 肠腸 肤膚 肮骯 肴餚 肾腎 肿腫 胀脹 胁脅 胆膽 胧朧 胨腖 胪臚 胫脛 胶膠 脍膾 脏臟 脐臍 脑腦 脓膿 脔臠'
    + ' 脚腳 脱脫 脶腡 脸臉 腊臘 腭齶 腰腰 腻膩 腼靦 腽膃 膑臏 臜臢 舆輿 舣艤 舰艦 舱艙 舻艫 艰艱 艺藝 节節'
    + ' 芈羋 芗薌 芜蕪 芦蘆 苁蓯 苇葦 苈藶 苋莧 苌萇 苍蒼 苎苧 苏蘇 苹蘋 茎莖 茏蘢 茑蔦 茔塋 茕煢 茧繭 荙薘'
    + ' 荚莢 荛蕘 荜蓽 荝莭 荞蕎 荟薈 荠薺 荡蕩 荣榮 荤葷 荥滎 荦犖 荧熒 荩藎 荪蓀 荫蔭 荬蕒 荭葒 荮葤 药藥'
    + ' 莅蒞 莱萊 莲蓮 莳蒔 莴萵 莶薟 获獲 莸蕕 莹瑩 莺鶯 萚蘀 萝蘿 萤螢 营營 萦縈 萧蕭 萨薩 葱蔥 蒇蕆 蒉蕢'
    + ' 蒋蔣 蒌蔞 蓝藍 蓟薊 蓠蘺 蓣蕷 蓥鎣 蓦驀 蔷薔 蔹蘞 蔺藺 蔼藹 蕲蘄 薮藪 藓蘚 藁藁 蘖櫱 虏虜 虑慮 虚虛'
    + ' 虫蟲 虬虯 虮蟣 虽雖 虾蝦 虿蠆 蚀蝕 蚁蟻 蚂螞 蚕蠶 蚬蜆 蛊蠱 蛎蠣 蛏蟶 蛮蠻 蛰蟄 蛱蛺 蛲蟯 蛳螄 蛴蠐'
    + ' 蛴蠐 蜕蛻 蜗蝸 蝇蠅 蝈蟈 蝉蟬 蝼螻 蝾蠑 螀螿 螨蟎 蟏蠨 衅釁 衔銜 补補 衬襯 衮袞 袄襖 袅裊 袜襪 袭襲'
    + ' 袯襏 装裝 裆襠 裈褌 裢褳 裣襝 裤褲 裥襉 褛褸 褴襤 襕襴 见見 观觀 规規 觅覓 视視 觇覘 览覽 觉覺 觊覬'
    + ' 觋覡 觌覿 觎覦 觏覯 觐覲 觑覷 觞觴 觯觶 言言 誉譽 誊謄 讠訁 计計 订訂 讣訃 认認 讥譏 讦訐 讧訌 讨討'
    + ' 让讓 讪訕 讫訖 训訓 议議 讯訊 记記 讱訒 讲講 讳諱 讴謳 讵詎 讶訝 讷訥 许許 讹訛 论論 讻訩 讼訟 讽諷'
    + ' 设設 访訪 诀訣 证證 诂詁 诃訶 评評 诅詛 识識 诇詗 诈詐 诉訴 诊診 诋詆 诌謅 词詞 诎詘 诏詔 译譯 诒詒'
    + ' 诓誆 诔誄 试試 诗詩 诘詰 诙詼 诚誠 诛誅 诜詵 话話 诞誕 诟詬 诠詮 诡詭 询詢 诣詣 诤諍 该該 详詳 诧詫'
    + ' 诨諢 诩詡 诫誡 诬誣 语語 诮誚 误誤 诰誥 诱誘 诲誨 诳誑 说說 诵誦 诶誒 请請 诸諸 诹諏 诺諾 读讀 诼諑'
    + ' 诽誹 课課 诿諉 谀諛 谁誰 谂諗 调調 谄諂 谅諒 谆諄 谇誶 谈談 谊誼 谋謀 谌諶 谍諜 谎謊 谏諫 谐諧 谑謔'
    + ' 谒謁 谓謂 谔諤 谕諭 谖諼 谗讒 谘諮 谙諳 谚諺 谛諦 谜謎 谝諞 谞諝 谟謨 谠讜 谡謖 谢謝 谣謠 谤謗 谥謚'
    + ' 谦謙 谧謐 谨謹 谩謾 谪謫 谫譾 谬謬 谭譚 谮譖 谯譙 谰讕 谱譜 谲譎 谳讞 谴譴 谵譫 谶讖 谷谷 豮豶 贝貝'
    + ' 贞貞 负負 贠貟 贡貢 财財 责責 贤賢 败敗 账賬 货貨 质質 贩販 贪貪 贫貧 贬貶 购購 贮貯 贯貫 贰貳 贱賤'
    + ' 贲賁 贳貰 贴貼 贵貴 贶貺 贷貸 贸貿 费費 贺賀 贻貽 贼賊 贽贄 贾賈 贿賄 赀貲 赁賃 赂賂 赃贓 资資 赅賅'
    + ' 赆贐 赇賕 赈賑 赉賚 赊賒 赋賦 赌賭 赍賫 赎贖 赏賞 赐賜 赑贔 赒賙 赓賡 赔賠 赕賧 赖賴 赘贅 赙賻 赚賺'
    + ' 赛賽 赜賾 赝贗 赞贊 赠贈 赡贍 赢贏 赣贛 赪赬 赵趙 赶趕 趋趨 趱趲 趸躉 跃躍 跄蹌 跞躒 践踐 跶躂 跷蹺'
    + ' 跸蹕 跹躚 跻躋 踊踴 踌躊 踪蹤 踬躓 踯躑 蹰躕 蹑躡 蹒蹣 蹰躕 蹿躥 躏躪 躜躦 躯軀 车車 轧軋 轨軌 轩軒'
    + ' 轪軑 轫軔 转轉 轭軛 轮輪 软軟 轰轟 轱軲 轲軻 轳轤 轴軸 轵軹 轶軼 轷軤 轸軫 轹轢 轺軺 轻輕 轼軾 载載'
    + ' 轾輊 轿轎 辀輈 辁輇 辂輅 较較 辄輒 辅輔 辆輛 辇輦 辈輩 辉輝 辊輥 辋輞 辌輬 辍輟 辎輜 辏輳 辐輻 辑輯'
    + ' 辒轀 输輸 辔轡 辕轅 辖轄 辗輾 辘轆 辙轍 辚轔 辞辭 辩辯 辫辮 边邊 辽遼 达達 迁遷 过過 迈邁 运運 还還'
    + ' 这這 进進 远遠 违違 连連 迟遲 迩邇 迳逕 迹跡 适適 选選 逊遜 递遞 逦邐 逻邏 遗遺 遥遙 邓鄧 邝鄺 邬鄔'
    + ' 邮郵 邹鄒 邺鄴 邻鄰 郏郟 郐鄶 郑鄭 郓鄆 郝郝 郦酈 郧鄖 郸鄲 酝醞 酦醱 酱醬 酽釅 酾釃 酿釀 释釋 里裡'
    + ' 鉴鑒 銮鑾 錾鏨 钅釒 钆釓 钇釔 针針 钉釘 钊釗 钋釙 钌釕 钍釷 钎釺 钏釧 钐釤 钑鈒 钒釩 钓釣 钔鍆 钕釹'
    + ' 钖鍚 钗釵 钘鈃 钙鈣 钚鈈 钛鈦 钜鉅 钝鈍 钞鈔 钟鐘 钠鈉 钡鋇 钢鋼 钣鈑 钤鈐 钥鑰 钦欽 钧鈞 钨鎢 钩鉤'
    + ' 钪鈧 钫鈁 钬鈥 钭鈄 钮鈕 钯鈀 钰鈺 钱錢 钲鉦 钳鉗 钴鈷 钵缽 钷鉕 钸鈽 钹鈸 钺鉞 钻鑽 钼鉬 钽鉭 钾鉀'
    + ' 钿鈿 铀鈾 铁鐵 铂鉑 铃鈴 铄鑠 铅鉛 铆鉚 铈鈰 铉鉉 铊鉈 铋鉍 铌鈮 铍鈹 铎鐸 铏鉶 铐銬 铑銠 铒鉺 铓鋩'
    + ' 铔錏 铕銪 铖鋮 铗鋏 铘鋣 铙鐃 铚鋜 铛鐺 铜銅 铝鋁 铞銱 铟銦 铠鎧 铡鍘 铢銖 铣銑 铤鋌 铥銩 铦銛 铧鏵'
    + ' 铨銓 铩鎩 铪鉿 铫銚 铬鉻 铭銘 铮錚 铯銫 铰鉸 铱銥 铲鏟 铳銃 铴鐋 铵銨 银銀 铷銣 铸鑄 铹鐒 铺鋪 铻鋙'
    + ' 铼錸 铽鋱 链鏈 铿鏗 销銷 锁鎖 锂鋰 锃鋥 锄鋤 锅鍋 锆鋯 锇鋨 锈銹 锉銼 锊鋝 锋鋒 锌鋅 锍鋶 锎鐦 锏鐧'
    + ' 锐銳 锑銻 锒鋃 锓鋟 锔鋦 锕錒 锖錆 锗鍺 锘鍩 错錯 锚錨 锛錛 锝鍀 锞錁 锟錕 锡錫 锢錮 锣鑼 锤錘 锥錐'
    + ' 锦錦 锧鑕 锨鍁 锩錈 锪鍃 锫錇 锬錟 锭錠 键鍵 锯鋸 锰錳 锱錙 锲鍥 锳鍈 锴鍇 锵鏘 锶鍶 锷鍔 锸鍤 锹鍬'
    + ' 锺鐘 锻鍛 锼鎪 锽鍠 锾鍰 锿鎄 镀鍍 镁鎂 镂鏤 镃鎡 镄鐨 镅鎇 镆鏌 镇鎮 镈鎛 镉鎘 镊鑷 镋钂 镌鐫 镍鎳'
    + ' 镎鎿 镏鎦 镐鎬 镑鎊 镒鎰 镓鎵 镔鑌 镕鎔 镖鏢 镗鏜 镙鏍 镚鏰 镛鏞 镜鏡 镝鏑 镞鏃 镟鏇 镠鏐 镡鐔 镢鐝'
    + ' 镣鐐 镤鏷 镥鑥 镦鐓 镧鑭 镨鐠 镩鑹 镪鏹 镫鐙 镬鑊 镭鐳 镮鐶 镯鐲 镰鐮 镱鐿 镲鑔 镳鑣 镴鑞 镵鑱 镶鑲'
    + ' 长長 门門 闩閂 闪閃 闫閆 闬閈 闭閉 问問 闯闖 闰閏 闱闈 闲閑 闳閎 间間 闵閔 闶閌 闷悶 闸閘 闹鬧 闺閨'
    + ' 闻聞 闼闥 闽閩 闾閭 闿闓 阀閥 阁閣 阂閡 阃閫 阄鬮 阅閱 阆閬 阇闍 阈閾 阉閹 阊閶 阋鬩 阌閿 阍閽 阎閻'
    + ' 阏閼 阐闡 阑闌 阒闃 阓闠 阔闊 阕闋 阖闔 阗闐 阘闒 阙闕 阚闞 阛闤 队隊 阳陽 阴陰 阵陣 阶階 际際 陆陸'
    + ' 陈陳 陉陘 陕陝 险險 随隨 隐隱 隶隸 隽雋 难難 雏雛 雠讎 雳靂 雾霧 霁霽 霭靄 靓靚 静靜 面面 靥靨 鞑韃'
    + ' 鞒鞽 鞯韉 韦韋 韧韌 韩韓 韪韙 韫韞 韬韜 韵韻 页頁 顶頂 顷頃 顸頇 项項 顺順 须須 顼頊 顽頑 顾顧 顿頓'
    + ' 颀頎 颁頒 颂頌 颃頏 预預 颅顱 领領 颇頗 颈頸 颉頡 颊頰 颋頲 颌頜 颍潁 颎熲 颏頦 颐頤 频頻 颒頮 颓頹'
    + ' 颔頷 颕頴 颖穎 颗顆 题題 颙顒 颚顎 颛顓 颜顏 额額 颞顳 颟顢 颠顛 颡顙 颢顥 颣纇 颤顫 颥顬 颦顰 颧顴'
    + ' 风風 飏颺 飐颭 飑颮 飒颯 飓颶 飔颸 飕颼 飖颻 飗飀 飘飄 飙飆 飚飈 飞飛 飨饗 餍饜 饣飠 饤飣 饥饑 饦飥'
    + ' 饧餳 饨飩 饩餼 饪飪 饫飫 饬飭 饭飯 饮飲 饯餞 饰飾 饱飽 饲飼 饳飿 饴飴 饵餌 饶饒 饷餉 饸餄 饹餎 饺餃'
    + ' 饻餏 饼餅 饽餑 饾餖 饿餓 馀餘 馁餒 馂餕 馃餜 馄餛 馅餡 馆館 馇餷 馈饋 馉餶 馊餿 馋饞 馌饁 馍饃 馎餺'
    + ' 馏餾 馐饈 馑饉 馒饅 馓饊 馔饌 馕饢 马馬 驭馭 驮馱 驯馴 驰馳 驱驅 驲馹 驳駁 驴驢 驵駔 驶駛 驷駟 驸駙'
    + ' 驹駒 驺騶 驻駐 驼駝 驽駑 驾駕 驿驛 骀駘 骁驍 骂罵 骃駰 骄驕 骅驊 骆駱 骇駭 骈駢 骉驫 骊驪 骋騁 验驗'
    + ' 骍騂 骎駸 骏駿 骐騏 骑騎 骒騍 骓騅 骕驌 骖驂 骗騙 骘騭 骙騤 骚騷 骛騖 骜驁 骝騮 骞騫 骟騸 骠驃 骡騾'
    + ' 骢驄 骣驏 骤驟 骥驥 骦驦 骧驤 骨骨 髅髏 髋髖 髌髕 鬓鬢 魇魘 魉魎 鱼魚 鱽魛 鱾魢 鱿魷 鲀魨 鲁魯 鲂魴'
    + ' 鲃䰾 鲄魺 鲅鲅 鲆鮃 鲇鯰 鲈鱸 鲉鮋 鲊鮓 鲋鮒 鲌鮊 鲍鮑 鲎鱟 鲏鮍 鲐鮐 鲑鮭 鲒鮚 鲓鮳 鲔鮪 鲕鮞 鲖鮦'
    + ' 鲗鯽 鲚鱭 鲛鮫 鲜鮮 鲞鯗 鲟鱘 鲠鯁 鲡鱺 鲢鰱 鲣鰹 鲤鯉 鲥鰣 鲦鰷 鲧鯀 鲨鯊 鲩鯇 鲪鮶 鲫鯽 鲬鯒 鲭鯖'
    + ' 鲮鯪 鲯鯕 鲰鯫 鲱鯡 鲲鯤 鲳鯧 鲴鯝 鲵鯢 鲶鯰 鲷鯛 鲸鯨 鲹鰺 鲺鯴 鲻鯔 鲼鱝 鲽鰈 鲾鰏 鲿鱨 鳀鯷 鳁�titles'
    + ' 鳂鰁 鳃鰓 鳄鱷 鳅鰍 鳆鰒 鳇鰉 鳊鯿 鳋鰠 鳌鰲 鳍鰭 鳎鰨 鳏鰥 鳐鰩 鳑鰟 鳒鰜 鳓鰳 鳔鰾 鳕鱈 鳖鱉 鳗鰻'
    + ' 鳘鰵 鳙鱅 鳛鰼 鳜鱖 鳝鱔 鳞鱗 鳟鱒 鳠鱯 鳡鱤 鳢鱧 鳣鱣 鸟鳥 鸠鳩 鸡雞 鸢鳶 鸣鳴 鸤鳲 鸥鷗 鸦鴉 鸧鶬'
    + ' 鸨鴇 鸩鴆 鸪鴣 鸫鶇 鸬鸕 鸭鴨 鸮鴞 鸯鴦 鸰鴒 鸱鴟 鸲鴝 鸳鴛 鸴鷽 鸵鴕 鸶鷥 鸷鷙 鸸鴯 鸹鴰 鸺鵂 鸻鴴'
    + ' 鸼鵃 鸽鴿 鸾鸞 鸿鴻 鹀鵐 鹁鵓 鹂鸝 鹃鵑 鹄鵠 鹅鵝 鹆鵒 鹇鷴 鹈鵜 鹉鵡 鹊鵲 鹋鶓 鹌鵪 鹍鶤 鹎鵯 鹏鵬'
    + ' 鹐鵮 鹑鶉 鹒鶊 鹓鵷 鹔鷫 鹕鶘 鹖鶡 鹗鶚 鹘鶻 鹙鶖 鹚鶿 鹛鶥 鹜鶩 鹝鷊 鹞鷂 鹟鶲 鹠鶹 鹡鶺 鹢鷁 鹣鶼'
    + ' 鹤鶴 鹥鷖 鹦鸚 鹧鷓 鹨鷚 鹩鷦 鹪鷦 鹫鷲 鹬鷸 鹭鷺 鹮䴉 鹯鸇 鹰鷹 鹱鸌 鹲鸏 鹳鸛 鹴鸘 鹾鹺 麦麥 麸麩'
    + ' 黄黃 黉黌 黡黶 黩黷 黪黲 黾黽 鼋黿 鼍鼉 鼗鼗 鼹鼴 齐齊 齑齏 齿齒 龀齔 龁齕 龂齗 龃齟 龄齡 龅齙 龆齠'
    + ' 龇齜 龈齦 龉齬 龊齪 龋齲 龌齷 龙龍 龚龔 龛龕 龟龜'
    + ' 后後';  /* 后：本产品几乎只用作「之后/以后/后台」，统一转後；「皇后」类极罕见，取舍可接受 */

  var S2T = {};
  S2T_PAIRS.split(/\s+/).forEach(function (p) { if (p.length >= 2) S2T[p[0]] = p[1]; });
  // 台/港用词覆盖（整词，先于逐字转换）——仅收 UI 常见差异词
  var TW_PHRASE = [
    ['信息', '資訊'], ['视频', '影片'], ['软件', '軟體'], ['硬件', '硬體'], ['默认', '預設'],
    ['界面', '介面'], ['登录', '登入'], ['登出', '登出'], ['注销', '登出'], ['账号', '帳號'],
    ['账户', '帳戶'], ['用户', '使用者'], ['网络', '網路'], ['在线', '線上'], ['点击', '點擊'],
    ['设置', '設定'], ['配置', '設定'], ['数据', '資料'], ['文件夹', '資料夾'], ['菜单', '選單'],
    ['二维码', 'QR 碼'], ['视频号', '影片號'], ['内存', '記憶體'], ['磁盘', '磁碟'], ['字体', '字型'],
    ['剪贴板', '剪貼簿'], ['服务器', '伺服器'], ['端口', '連接埠'], ['回车', 'Enter'], ['打印', '列印'],
    ['注册', '註冊'], ['联系', '聯繫'], ['备注', '備註'], ['批注', '批註'], ['标注', '標註'],
    ['下载', '下載'], ['上传', '上傳'], ['复制', '複製'], ['粘贴', '貼上'], ['缓存', '快取'],
    ['进程', '行程'], ['线程', '執行緒'], ['队列', '佇列'], ['函数', '函式'], ['数组', '陣列'],
    ['对象', '物件'], ['属性', '屬性'], ['变量', '變數'], ['字符', '字元'], ['字符串', '字串'],
    ['标签', '標籤'], ['日志', '日誌'], ['用户名', '使用者名稱'], ['在线', '線上'], ['离线', '離線'],
    ['登录日志', '登入日誌'], ['下线', '下線'], ['上线', '上線']
  ];
  function s2t(str) {
    var out = str;
    for (var i = 0; i < TW_PHRASE.length; i++) {
      out = out.split(TW_PHRASE[i][0]).join('\u0000' + i + '\u0001'); // 占位，防逐字转换再动它
    }
    var r = '';
    for (var k = 0; k < out.length; k++) { var c = out[k]; r += (S2T[c] || c); }
    for (var j = 0; j < TW_PHRASE.length; j++) {
      r = r.split('\u0000' + j + '\u0001').join(TW_PHRASE[j][1]);
    }
    return r;
  }

  // ---- 英文字典（key = 简体中文串）。缺失则回退简中。登录页 + 通用。后续版本按页补充。 ----
  var EN = {
    // —— 通用 / 登录页 ——
    '统一登录': 'Sign In', '统一账号服务': 'Universal SSO', 'Universal SSO Platform': 'Universal SSO Platform',
    '账号登录': 'Password', '注册账号': 'Sign Up', '验证码': 'Code', '密码': 'Password',
    '登录': 'Sign In', '登录 ›': 'Sign In ›', '注册': 'Register', '获取': 'Send', '获取验证码': 'Get Code',
    '账号': 'Account', '邮箱': 'Email', '手机号': 'Phone', '账号类型': 'Account Type',
    '邮箱 / 手机号 / 用户名 / UID': 'Email / Phone / Username / UID',
    '账号：邮箱 / 手机 / UID / 用户名': 'Account: Email / Phone / UID / Username',
    '6 位验证码': '6-digit code', '请输入密码': 'Enter password', '请输入邮箱地址': 'Enter email address',
    '邮箱地址': 'Email address', '显示名称': 'Display name', '确认密码': 'Confirm password',
    '密码（≥6位）': 'Password (≥6 chars)', '新密码（至少 8 位）': 'New password (≥8 chars)',
    '设置密码': 'Set password', '重置密码': 'Reset password', '找回密码': 'Recover password',
    '忘记密码': 'Forgot password', '搜索': 'Search', '关闭': 'Close', '取消': 'Cancel', '可选': 'optional',
    '验证码登录仅支持邮箱或手机号；密码登录四种均可': 'Code login supports email or phone only; password login accepts all four.',
    '输入绑定了邮箱或手机号的账号，我们会发送验证码。': 'Enter an account bound to an email or phone, and we will send a code.',
    '已有账号，去登录': 'Already have an account? Sign in',
    '第三方快捷登录': 'Quick sign-in', '其它登录方式': 'Other sign-in methods',
    '改用其他方式登录': 'Use another method', '改用验证码 / 恢复码': 'Use code / recovery code',
    '用恢复码登录': 'Use recovery code', '验证并登录': 'Verify & sign in', '两步验证': 'Two-factor authentication',
    '请输入身份验证器 App 里的 6 位动态验证码；若已开启「实时确认码」，也可打开 QWQ App / 控制台「实时确认」输入里面的确认码':
      'Enter the 6-digit code from your authenticator app. If live confirmation is enabled, you can also open the QWQ App / console "Live Confirm" and enter the code shown there.',
    '在 App 上点「批准」': 'Tap "Approve" in the app',
    '已向你的手机 App 发送登录请求,': 'A sign-in request was sent to your phone app,',
    '即可登录。': 'to sign in.',
    '登录到组织（IAM 用户）': 'Sign in to organization (IAM user)',
    '选择组织…': 'Select organization…', '组织密码': 'Organization password',
    '组织密码（未设则用平台密码）': 'Org password (falls back to platform password)',
    '或输入组织码搜索不公开的组织': 'Or enter an org code to find an unlisted organization',
    '仅登录到所选组织；若该组织启用独立安全，登录后不可切换到其他组织或个人账号，需重新登录。':
      'Signs in to the selected organization only. If independent security is enabled, you cannot switch to another organization or personal account after signing in — re-login is required.',
    '该系统开放了多个登录主体，请选择用哪个登录': 'This system has multiple sign-in providers — choose which one to use',
    '登录即代表同意': 'By signing in you agree to the', '与': 'and', '服务条款': 'Terms of Service', '隐私政策': 'Privacy Policy',
    '管理员尚未设置该文档内容。': 'The administrator has not set this document yet.',
    '您正在登录': 'You are signing in to', '登录后将返回该应用继续': 'You will return to this app after signing in',
    '检测到手机，可用 QWQ SSO App 登录': 'Phone detected — you can sign in with the QWQ SSO App',
    '打开 App': 'Open App', '未安装？直接在下方网页登录': 'Not installed? Sign in on the web below',
    '复制本页链接': 'Copy page link', '点击刷新二维码': 'Click to refresh QR code',
    '🔑 用 Passkey 登录': '🔑 Sign in with Passkey',
    '未配置 SSO 地址？请联系管理员在「环境变量」中设置': 'No SSO address configured? Ask an admin to set it under "Environment Variables".',
    '未接入 SSO？以演示账号进入（开发预览）': 'Not connected to SSO? Enter with a demo account (dev preview)',
    '选择演示角色': 'Choose a demo role',
    '👑 VIP 用户（500积分）': '👑 VIP user (500 pts)', '👤 普通用户': '👤 Regular user',
    '📋 运营管理员': '📋 Operations admin', '🛡️ 超级管理员': '🛡️ Super admin',
    '账号所属域': 'Account domain', '账号类型 ': 'Account type',
    '— 不限 —': '— Any —', '自定义…': 'Custom…', '自定义域名': 'Custom domain',
    '例：@company.com': 'e.g. @company.com', 'QQ 邮箱': 'QQ Mail', '网易': 'NetEase', '钉': 'DingTalk', '书': 'Feishu',
    '应用': 'Apps', '电话区号': 'Country code', '再次输入': 'Enter again', '选择组织': 'Select organization',
    '+86 中国大陆': '+86 Mainland China', '+852 香港': '+852 Hong Kong', '+853 澳门': '+853 Macau',
    '+886 台湾': '+886 Taiwan', '+1 美国/加拿大': '+1 US/Canada', '+44 英国': '+44 UK', '+81 日本': '+81 Japan',
    '收起 ↑': 'Collapse ↑',
    // —— 三方平台名（登录/绑定处常见；品牌名按通用英文）——
    '微信': 'WeChat', '企业微信': 'WeCom', 'QQ': 'QQ', '微博': 'Weibo', '支付宝': 'Alipay',
    '钉钉': 'DingTalk', '飞书': 'Feishu', '抖音': 'Douyin', '快手': 'Kuaishou', '小红书': 'RED',
    '哔哩哔哩': 'Bilibili', 'Apple': 'Apple', 'Google': 'Google', 'Microsoft': 'Microsoft', 'GitHub': 'GitHub',

    // —— 安装向导 setup.html ——
    '安装向导 — 统一登录系统': 'Setup Wizard — Universal SSO', '正在初始化系统…': 'Initializing…',
    '统一登录系统': 'Universal SSO', '安装向导': 'Setup Wizard',
    '已经在别处部署过、手上有导出 / 备份文件？可以直接': 'Already deployed elsewhere with an export / backup file? You can',
    '从备份恢复全站数据 →': 'Restore all data from backup →', '从备份恢复': 'Restore from backup',
    '📄 上传文件': '📄 Upload file', '☁️ 从存储桶': '☁️ From bucket',
    '备份文件（qwq-sso-*.zip / *.db.gz）': 'Backup file (qwq-sso-*.zip / *.db.gz)',
    '解密口令（加密备份才需要）': 'Decryption passphrase (encrypted backups only)', '校验并预览': 'Verify & preview',
    '存储类型': 'Storage type', '阿里云 OSS': 'Aliyun OSS', '服务器本地目录': 'Local server directory', '列出备份': 'List backups',
    '管理员账号': 'Admin account', '站点配置': 'Site config', '功能选择': 'Features', '快速配置': 'Quick config', '完成': 'Done',
    '创建超级管理员账号': 'Create super admin account',
    '此账号将拥有系统全部权限（管理员 Lv.1），安装完成后可在控制台添加更多管理员。': 'This account has full system privileges (Admin Lv.1). You can add more admins in the console after setup.',
    '管理员姓名': 'Admin name', '登录邮箱': 'Login email', '登录密码': 'Login password', '下一步 →': 'Next →',
    '站点基本配置': 'Basic site config',
    '配置站点对外访问地址，这将影响所有 OAuth 回调地址的生成。': 'Set the public site address — it affects all generated OAuth callback URLs.',
    '站点名称': 'Site name', '显示在登录页面和系统内各处。': 'Shown on the login page and throughout the system.',
    '服务根地址（BASE_URL）': 'Service base URL (BASE_URL)', '对外可访问的完整地址，': 'The full publicly accessible address,',
    '末尾不加 /': 'no trailing /', '。已自动填成当前访问地址，确认即可。': '. Pre-filled with the current address — just confirm.',
    '可填真实域名，也可填': 'Use a real domain, or', 'http://你的IP:11451': 'http://your-IP:11451',
    '这种 IP+端口形式；本地开发填': 'an IP+port form; for local dev use',
    'OAuth 回调地址将自动以此地址为前缀生成。': 'OAuth callback URLs are generated with this address as prefix.',
    '运行环境': 'Environment',
    'production（生产环境，启用限流和安全策略）': 'production (rate limiting & security policies on)',
    'development（开发环境，验证码打印到控制台）': 'development (codes printed to console)',
    '高级设置（密钥，可选）': 'Advanced (secrets, optional)',
    '已在首次启动时自动生成强随机 JWT / 会话密钥': 'Strong random JWT / session secrets were auto-generated on first start',
    '，无需再设环境变量。': ', no env vars needed.',
    '留空即沿用自动生成的值；只有想用自己指定的密钥时才填写（或点「随机生成」）。': 'Leave blank to keep the auto-generated values; fill in only to use your own secrets (or click "Generate").',
    'JWT 密钥（JWT_SECRET）': 'JWT secret (JWT_SECRET)', '随机生成': 'Generate',
    '会话密钥（SESSION_SECRET）': 'Session secret (SESSION_SECRET)',
    '⚠️ 改动 JWT 密钥会让已签发的登录令牌全部失效；首装时尚无用户登录，可放心设置。': '⚠️ Changing the JWT secret invalidates all issued tokens; safe during first install when no users are signed in.',
    '← 上一步': '← Back', '选择开启的功能': 'Choose features to enable',
    '勾选需要启用的功能模块。未填写对应环境变量的功能将显示「功能未开放」提示，安装后可随时在管理端调整。': 'Check the modules to enable. Features without their env vars show "not enabled"; adjust anytime in the console after setup.',
    '账号登录方式': 'Login methods', '邮箱登录': 'Email login', '邮箱验证码 + 邮箱密码': 'Email code + password',
    '短信验证码': 'SMS code', '需配置短信服务商': 'Requires SMS provider', '微信扫码': 'WeChat QR',
    '微信公众号网页授权': 'WeChat Official Account web auth', '企业微信自建应用登录': 'WeCom custom app login',
    '飞书自建应用 OAuth': 'Feishu custom app OAuth', '钉钉 OAuth 2.0': 'DingTalk OAuth 2.0',
    '需企业认证': 'Requires enterprise verification', '企业': 'Enterprise', '快手开放平台 OAuth': 'Kuaishou Open Platform OAuth',
    '需申请合作资质': 'Requires partnership', '合作': 'Partner', '需申请合作开发者': 'Requires partner developer',
    '系统功能': 'System features', '实名认证（KYC）': 'Identity verification (KYC)', '接入实人认证接口': 'Integrates real-person verification',
    '积分商城': 'Points store', '签到积分兑换权益': 'Check-in points & redemptions', '开放 API': 'Open API',
    '供第三方系统对接调用': 'For third-party integration', '快速配置接口（可选）': 'Quick config (optional)',
    '现在填写可让对应功能立即生效；也可跳过，安装完成后在管理端「环境变量」中补充。': 'Fill in now to enable features immediately, or skip and add later under "Environment Variables" in the console.',
    '📮 消息分发（QWQ Message）': '📮 Message dispatch (QWQ Message)', '分发中心地址': 'Dispatch center URL',
    'API 密钥': 'API key', '短信通道组': 'SMS channel group', '邮件通道组': 'Email channel group',
    '💡 以上配置均为可选。跳过后可随时在': '💡 All above are optional. You can add them anytime under',
    '管理端 → 环境变量': 'Console → Environment Variables', '中补充，保存即生效（无需重启服务）。': ', effective on save (no restart needed).',
    '跳过，直接完成': 'Skip & finish', '保存并完成安装': 'Save & finish setup', '安装完成！': 'Setup complete!',
    '系统已初始化完毕，以下是你的登录信息，': 'The system is initialized. Here is your login info —', '请妥善保存。': 'please keep it safe.',
    '⚠️ 未填写的接口环境变量可在登录后进入': '⚠️ Unset env vars can be added after login under',
    '中随时补充，填写保存后功能即刻生效。': ', effective immediately on save.',
    '进入登录页面 →': 'Go to login page →', '直接进入控制台': 'Enter console directly',
    '如：系统管理员': 'e.g. System Admin', '至少 8 位，建议包含大小写和数字': 'At least 8 chars; mix upper/lowercase and digits',
    '再次输入密码': 'Enter password again', '留空＝沿用已自动生成的密钥': 'Blank = keep the auto-generated secret',
    '留空＝保留备份里的值': 'Blank = keep the value from backup',
    '请输入有效的邮箱地址': 'Enter a valid email address', '密码至少 8 位': 'Password must be at least 8 chars',
    '两次密码输入不一致': 'Passwords do not match', '服务根地址不能为空': 'Base URL cannot be empty',
    '地址需以 http:// 或 https:// 开头': 'Address must start with http:// or https://',
    '正在初始化系统，请稍候…': 'Initializing, please wait…', '安装失败，请检查填写内容': 'Setup failed — please check your input',
    '网络错误，请检查服务是否正常运行': 'Network error — check whether the service is running',
    '📧 邮箱登录': '📧 Email login', '📱 短信验证码': '📱 SMS code', '💬 微信扫码': '💬 WeChat QR', '🏢 企业微信': '🏢 WeCom',
    '📗 飞书': '📗 Feishu', '📌 钉钉': '📌 DingTalk', '🎵 抖音': '🎵 Douyin', '▶️ 快手': '▶️ Kuaishou', '📕 小红书': '📕 RED',
    '🪪 实名认证': '🪪 Identity verification', '🛒 积分商城': '🛒 Points store', '⚙️ 开放 API': '⚙️ Open API', '处理中…': 'Processing…',
    '⚠️ 该邮箱已有账号，安装后将自动升级为超级管理员': '⚠️ This email already has an account; it will be upgraded to super admin after setup',
    '✓ 邮箱可用': '✓ Email available', 'Cloudflare 账户 ID（32 位，或填 Endpoint）': 'Cloudflare account ID (32 chars, or an Endpoint)',
    '存储桶名称': 'Bucket name', '目录前缀（可选）': 'Path prefix (optional)', '自定义 Endpoint（可选）': 'Custom Endpoint (optional)',
    '地域，如 oss-cn-hangzhou': 'Region, e.g. oss-cn-hangzhou', '本地目录（留空 = 数据库目录下 backups/）': 'Local directory (blank = backups/ under the DB directory)',
    '这会用备份覆盖当前全站数据并重启。请输入「恢复全站数据」确认：': 'This overwrites all current data with the backup and restarts. Type "恢复全站数据" to confirm:',
    '恢复全站数据': '恢复全站数据', '确认口令不正确': 'Confirmation phrase is incorrect', '正在恢复，系统即将重启…': 'Restoring — the system will restart shortly…',
    '未知': 'Unknown', '字段：': 'Field: ', '站点地址 BASE_URL': 'Site address BASE_URL',
    'Passkey / OIDC 回调、页脚都依赖它，换域名务必改': 'Passkey / OIDC callbacks and the footer depend on it — change it when the domain changes',
    '站点名称 SITE_NAME': 'Site name SITE_NAME', '运行环境 NODE_ENV': 'Environment NODE_ENV',
    '消息分发地址 QWQ_MESSAGE_URL': 'Message dispatch URL QWQ_MESSAGE_URL', '消息分发密钥 QWQ_MESSAGE_KEY': 'Message dispatch key QWQ_MESSAGE_KEY',
    '短信通道组 QWQ_MESSAGE_SMS_GROUP': 'SMS channel group QWQ_MESSAGE_SMS_GROUP', '邮件通道组 QWQ_MESSAGE_EMAIL_GROUP': 'Email channel group QWQ_MESSAGE_EMAIL_GROUP',
    '已配置': 'Configured', '未配置': 'Not configured', '（空）': '(empty)', '（不能为空）': '(cannot be empty)',
    '（需勾选「确认覆盖」）': '(must check "confirm overwrite")', '已恢复，系统正在重启。请稍候刷新页面。': 'Restored — the system is restarting. Refresh in a moment.',
    '恢复失败': 'Restore failed', '请选择备份文件': 'Please choose a backup file', '校验中…': 'Verifying…', '校验失败': 'Verification failed',
    '（请填解密口令）': '(enter decryption passphrase)', '应用改动并恢复': 'Apply changes & restore', '确认恢复（覆盖并重启）': 'Confirm restore (overwrite & restart)',
    '加载中…': 'Loading…', '列出失败': 'Listing failed', '该存储桶里没有备份文件。': 'No backup files in this bucket.',
    '如果这份备份有加密口令请输入（没有就留空）：': 'If this backup has a passphrase, enter it (leave blank if none):',
    '已恢复，系统正在重启。': 'Restored — the system is restarting.', '（请检查解密口令）': '(check the decryption passphrase)',
    '留空＝保留备份里的值': 'Blank = keep the value from backup',

    // —— 登录成功 login-success.html ——
    '登录成功 - 统一登录系统': 'Signed in — Universal SSO', '登录成功': 'Signed in', '欢迎回来！': 'Welcome back!',
    '← 返回登录': '← Back to login', '立即进入 →': 'Continue →', '正在验证 Token…': 'Verifying token…',
    '5 秒后自动跳转…': 'Redirecting in 5s…', '退出登录': 'Sign out', '用户': 'User',
    '✓ Token 验证通过，即将进入系统': '✓ Token verified — entering the system', '✗ Token 验证失败：': '✗ Token verification failed: ',
    '未知错误': 'Unknown error', '请返回登录页重新登录': 'Please go back to the login page and sign in again',
    '⚠ 网络错误，无法验证': '⚠ Network error — cannot verify', ' 秒后自动跳转…': 's until redirect…',

    // —— 访客通行码 pass.html ——
    '访客通行码 · QWQ SSO': 'Visitor Pass · QWQ SSO', '访客通行码': 'Visitor Pass',
    '出示此二维码给门口扫码机': 'Show this QR code to the door scanner',
    '链接缺少凭证编号': 'Link is missing the pass code', '网络错误': 'Network error', '凭证无效或不存在': 'Pass invalid or not found',
    '不限时间': 'No time limit', '访客': 'Visitor', '有效': 'Valid', '已失效': 'Expired',
    ' · 仅子码': ' · sub-code only', ' · 需陪同': ' · escort required', '获取失败': 'Fetch failed',
    '把这个二维码对准门口扫码机即可通行。请勿外传。': 'Point this QR code at the door scanner to pass. Do not share it.',

    // —— 门禁扫码终端 access-terminal.html ——
    '门禁扫码终端 · QWQ SSO': 'Access Terminal · QWQ SSO', '🚪 门禁扫码终端': '🚪 Access Scan Terminal',
    '把这台设备（平板/旧手机/电脑）当作门口的扫码机：选门 → 扫用户出示的动态二维码 → 自动判定开门。': 'Use this device (tablet / old phone / PC) as a door scanner: pick a door → scan the user\'s dynamic QR → access is decided automatically.',
    '服务器地址（默认当前站点，一般不用改）': 'Server address (defaults to current site; usually no change needed)',
    '门禁 API Key（sk_live_ 需在后台给本机出口 IP 配可信 IP；sk_test_ 走沙盒演示）': 'Access API Key (sk_live_ needs this machine\'s egress IP in trusted IPs; sk_test_ uses sandbox demo)',
    '选择本终端守护的门': 'Door this terminal guards', '— 先填 Key 并加载 —': '— Fill in Key and load first —',
    '加载门': 'Load doors', '进入扫码': 'Start scanning',
    '提示：动态码 45 秒失效且一次性，截图无法复用。设备需摄像头权限；不支持摄像头时可用「手动输入」。': 'Note: dynamic codes expire in 45s and are single-use; screenshots cannot be reused. Camera permission required; use "Manual input" if unsupported.',
    '守护：': 'Guarding: ',
    '本浏览器不支持原生扫码（BarcodeDetector）。请用下方手动输入，或换用较新的 Chrome/Edge。': 'This browser does not support native scanning (BarcodeDetector). Use manual input below, or switch to a newer Chrome/Edge.',
    '手动输入开门码': 'Manually enter access code', '开门校验': 'Verify access', '返回设置': 'Back to settings',
    '请先填写 API Key': 'Enter the API Key first', '加载失败 ': 'Load failed ', '（无可用门）': '(no doors available)',
    '没有已启用的门，请先到后台「门禁管理」新建。': 'No enabled doors — create one under "Access Management" in the console first.',
    '网络错误：': 'Network error: ', '请先选择门（点「加载门」）': 'Select a door first (click "Load doors")',
    '无法启用摄像头：': 'Cannot enable camera: ', '（可用手动输入）': '(manual input available)', '请输入开门码': 'Enter the access code',
    '校验失败 ': 'Verification failed ', '通行': 'Granted', '等待陪同人': 'Waiting for escort', '拒绝': 'Denied',
    '带入：': 'Escorted in: ',

    // —— 授权确认 authorize.html ——
    '授权确认 · QWQ SSO': 'Authorize · QWQ SSO', '正在加载…': 'Loading…',
    '请输入登录密码': 'Enter your login password', '两步验证 6 位动态码': '2FA 6-digit code',
    '加载失败': 'Load failed', '网络错误，请重试': 'Network error — please retry', '请输入密码或动态验证码': 'Enter password or 2FA code',
    '验证中…': 'Verifying…', '验证并继续': 'Verify & continue', '验证失败': 'Verification failed', '未命名': 'Unnamed',
    '必需': 'Required', '敏感': 'Sensitive', '授权失败': 'Authorization failed',

    // ============ 控制台 dashboard.html（高频 chrome；样例数据不收录，英文缺失处回退简中） ============
    // —— 品牌 / 模式 / 顶栏 ——
    '统一账号服务': 'Universal Accounts', 'Universal SSO Platform': 'Universal SSO Platform',
    '用户端': 'User', '管理端': 'Admin', '管理服务': 'ADMIN',
    // —— 管理端导航分组 ——
    '身份与组织': 'Identity & Orgs', '账号治理': 'Account Governance', '应用与接入': 'Apps & Access',
    '门禁与设备': 'Access & Devices', '运营内容': 'Operations', '日志与审计': 'Logs & Audit', '系统设置': 'System',
    // —— 管理端导航项 ——
    '用户管理': 'Users', '分组标签': 'Groups & Tags', '组织管理': 'Organizations', '等级管理': 'Levels',
    '注销与删除': 'Deletion & Removal', '异常账号': 'Anomalous Accounts', '权限授权': 'Permission Grants',
    '限权管理员': 'Scoped Admins', '应用管理': 'App Management', 'API 调用': 'API Calls', '登录跳转': 'Login Redirect',
    'SCIM 同步': 'SCIM Sync', '插件': 'Plugins', '门禁管理': 'Access Control', '设备管理': 'Devices',
    '身份核验': 'Identity Check', '商城管理': 'Store Management', '公告管理': 'Announcements',
    '登录协议': 'Login Agreements', '审计存证': 'Audit Chain', '系统配置': 'System Config',
    '短信区号通道': 'SMS Country Channels', '数据备份': 'Data Backup', '域名验证文件': 'Domain Verify Files',
    '关于 / 更新': 'About / Update',
    // —— 用户端导航 ——
    '首页': 'Home', '账号设定': 'Account Settings', '我的组织': 'My Orgs', '我的设备': 'My Devices',
    '门禁': 'Access', '应用市场': 'App Store', '公共账号': 'Shared Accounts', '打印': 'Print', '备忘录': 'Memos',
    // —— 账号菜单 ——
    '经典': 'Classic', '清新': 'Fresh', '配色': 'Theme', '浅色': 'Light', '深色': 'Dark', '跟随': 'Auto',
    // —— 通用动作 ——
    '保存': 'Save', '保存修改': 'Save changes', '取消': 'Cancel', '删除': 'Delete', '编辑': 'Edit', '新建': 'New',
    '添加': 'Add', '移除': 'Remove', '启用': 'Enable', '停用': 'Disable', '禁用': 'Disable', '撤销': 'Revoke',
    '撤回': 'Withdraw', '批准': 'Approve', '驳回': 'Reject', '拒绝': 'Deny', '刷新': 'Refresh', '复制': 'Copy',
    '复制全部': 'Copy all', '绑定': 'Bind', '授权': 'Authorize', '确定': 'OK', '提交': 'Submit', '确认': 'Confirm',
    '再次确认': 'Confirm again', '确认合并': 'Confirm merge', '确认兑换': 'Confirm redeem', '确认转账': 'Confirm transfer',
    '下一步': 'Next', '上一步': 'Back', '返回': 'Back', '导出': 'Export', '导出 CSV': 'Export CSV', '预览': 'Preview',
    '上架': 'List', '下架': 'Delist', '开启': 'On', '关闭': 'Off', '随机生成': 'Generate', '生成兑换码': 'Generate code',
    '调整积分': 'Adjust points', '移到文件夹': 'Move to folder', '安装插件': 'Install plugin', '创建密钥': 'Create key',
    '新增商品': 'Add item', '新建备忘录': 'New memo', '新建主体': 'New organization', '全选': 'Select all',
    '确认兑换': 'Confirm redeem', '全部': 'All', '全部类型': 'All types', '仅显示活跃': 'Active only',
    // —— 状态 / 结果 ——
    '加载中': 'Loading', '加载中…': 'Loading…', '加载失败': 'Load failed', '处理中…': 'Processing…', '校验中…': 'Verifying…',
    '成功': 'Success', '失败': 'Failed', '未知': 'Unknown', '未知错误': 'Unknown error', '网络错误': 'Network error',
    '操作失败': 'Operation failed', '操作失败：': 'Operation failed: ', '保存失败': 'Save failed', '保存失败：': 'Save failed: ',
    '⚠️ 保存失败': '⚠️ Save failed', '删除失败': 'Delete failed', '删除失败：': 'Delete failed: ', '⚠️ 删除失败': '⚠️ Delete failed',
    '创建失败': 'Create failed', '添加失败': 'Add failed', '添加失败：': 'Add failed: ', '生成失败': 'Generate failed',
    '发送失败': 'Send failed', '合并失败': 'Merge failed', '合并失败：': 'Merge failed: ', '撤销失败': 'Revoke failed',
    '撤销失败：': 'Revoke failed: ', '清除失败：': 'Clear failed: ', '恢复失败': 'Restore failed', '恢复失败：': 'Restore failed: ',
    '更新失败': 'Update failed', '部分失败': 'Partially failed', '已保存': 'Saved', '已删除': 'Deleted', '✓ 已删除': '✓ Deleted',
    '已停用': 'Disabled', '已启用': 'Enabled', '已开启': 'On', '已撤销': 'Revoked', '已复制': 'Copied', '✓ 已复制': '✓ Copied',
    '✓ 已添加': '✓ Added', '已配置': 'Configured', '未配置': 'Not configured', '已绑定': 'Bound', '未绑定': 'Not bound',
    '已授权': 'Authorized', '已认证': 'Verified', '已实名': 'Verified', '已使用': 'Used', '未使用': 'Unused', '未归类': 'Uncategorized',
    '已选': 'Selected', '进行中': 'In progress', '待审核': 'Pending', '正常': 'Active', '在职': 'Active', '功能已开启': 'Feature enabled',
    '功能已开启': 'Feature enabled', '未开启': 'Off', '确认内容不正确，已取消': 'Confirmation did not match — cancelled.',
    '确认词不正确，已取消': 'Confirmation did not match — cancelled.', '暂无记录': 'No records', '暂无应用': 'No apps',
    '以下没有成功：\n': 'The following did not succeed:\n', '已配置，留空不修改': 'Configured; leave blank to keep',
    '已设置，留空不修改': 'Set; leave blank to keep', 'on（默认开）': 'on (default on)',
    // —— 常见字段 / 标签 ——
    '状态': 'Status', '类型': 'Type', '时间': 'Time', '名称': 'Name', '操作': 'Action', '备注': 'Note', '备注（可选）': 'Note (optional)',
    '说明': 'Description', '标题': 'Title', '颜色': 'Color', '级别': 'Level', '方向': 'Direction', '部门': 'Department',
    '组织': 'Organization', '所属组织': 'Organization', '组织内 UID': 'Org UID', '用户': 'User', '用户编号': 'User ID',
    '积分': 'Points', '当前积分': 'Current points', '积分数量': 'Points amount', '手机': 'Phone', '手机号': 'Phone',
    '手机号码': 'Phone number', '邮箱': 'Email', '邮箱地址': 'Email address', '企业邮箱': 'Corporate email', '验证码': 'Code',
    '登录密码': 'Login password', '6 位动态码': '6-digit code', 'IP 地址': 'IP address', '可信 IP': 'Trusted IP',
    '密钥名称': 'Key name', '应用名称': 'App name', '应用描述': 'App description', '商品': 'Item', '消耗积分': 'Points cost',
    '兑换码': 'Redemption code', '回调地址': 'Callback URL', '结果回调地址': 'Result callback URL', '应用内登录地址': 'In-app login URL',
    '联系方式': 'Contact', '主要': 'Primary', '重要': 'Important', '时段': 'Time window', '生效时段': 'Active window',
    '颜色': 'Color', '标签': 'Tag', '用户标签': 'User tags', '普通用户组': 'Regular user group', '生效时段': 'Active window',
    '基本信息': 'Basic info', '登录方式': 'Login methods', '邮箱密码': 'Email password', '微信公众号': 'WeChat Official Account',
    '微信扫码': 'WeChat QR', '短信通道组': 'SMS channel group', '连续签到天数': 'Check-in streak', '本周': 'This week',
    '授权应用': 'Authorized apps', '普通用户': 'Regular user', '普通': 'Regular', '紧急': 'Urgent', '手动': 'Manual', '彩色': 'Color',
    '文件': 'File', '有密码': 'Has password', '管理员': 'Admin', '实名认证': 'Identity verification', '功能次数码': 'Feature-quota code',
    '所有登录用户': 'All signed-in users', '所属组织': 'Organization', '（无名）': '(unnamed)', '（组织内UID': '(org UID',
    // —— 占位 / 提示 ——
    'UID / 昵称 / 邮箱 / 手机 / 组织…': 'UID / nickname / email / phone / org…', '如：系统管理员': 'e.g. System Admin',
    '如：人事管理系统': 'e.g. HR System', '简述应用功能': 'Briefly describe the app', '搜索名称/序列号': 'Search name / serial',
    '搜索': 'Search', '邮箱 / 手机 / UID / 用户名': 'Email / Phone / UID / Username', '在「登录方式绑定」中管理': 'Managed under "Login Methods"',
    '图标（Emoji）': 'Icon (Emoji)', '分类（可选，同名归为一类）': 'Category (optional; same name groups together)',
    // —— 登录跳转策略 ——
    '直跳': 'Direct', '倒计时': 'Countdown', '需确认': 'Confirm', '强确认': 'Strong confirm', '任意场景': 'Any scenario',
    '首次授权': 'First authorization', '已授权再登': 'Re-login after grant', '任意凭证': 'Any credential',
    '账号密码': 'Password', '第三方登录': 'Third-party login', '用户自选': 'User choice', '只开放一个': 'Expose one only',
    '顺序优先': 'Order priority', '最少调用优先': 'Least-used first',
    // —— 备份 / 轮询 ——
    '数据导出 / 导入': 'Data export / import', '导出全部数据': 'Export all data', '导入恢复…': 'Import & restore…',
    '只手动': 'Manual only', '每小时': 'Hourly', '每 6 小时': 'Every 6 hours', '每天': 'Daily', '每周': 'Weekly', '小时': 'hours',
    'QWQ Message 分发中心': 'QWQ Message dispatch center', 'QWQ Message': 'QWQ Message',
    // —— 门禁 / 联邦 ——
    '生成跨域码': 'Generate cross-domain code', '用跨域码加入': 'Join via cross-domain code', '+ 签发访客码': '+ Issue visitor pass',
    '+ 登记设备': '+ Register device', '全部我管理的组织': 'All orgs I manage',
    // —— API 密钥 ——
    '新建 API 密钥': 'New API key', '* 必填': '* required', '*必填': '* required',
    // —— 签到 / 商城 ——
    '✓ 立即签到': '✓ Check in now', '当前积分': 'Current points', '我的兑换券': 'My coupons', '兑换记录': 'Redemption history',
    '获得': 'Gain', '或': 'or', '积分排行': 'Leaderboard', '确认转账': 'Confirm transfer',
    // —— 协议 / 公告 ——
    '服务条款': 'Terms of Service', '隐私政策': 'Privacy Policy', '• 列表': '• List',
    // —— 其它常见 ——
    '确定删除该联系方式？': 'Delete this contact?', '合并账号': '合并账号', '彻底清除': '彻底清除', '注销账号': '注销账号',
    '迁移': '迁移', '撤销合并': '撤销合并', '恢复全站数据': '恢复全站数据',
    // —— 用户管理页（默认落地页，补全常见标签）——
    '当前组织': 'Current org', '账号详情': 'Account details', '+ 新建用户': '+ New user', '全选当前列表': 'Select all',
    '显示名': 'Display name', '用户等级': 'User level', 'API 请求标识符': 'API request identifier', '注册时间': 'Registered',
    '注册用户总数': 'Total users', '本月新增': 'New this month', '今日活跃': 'Active today', '已实名认证': 'Identity verified',
    '近 7 日新增用户': 'New users (last 7 days)', '不属于任何组织': 'Not in any organization',
    '按实名 / unionid / 企业微信 UserId / 姓名 / 邮箱前缀找出可能是同一人的账号，批量合并（仅超级管理员）':
      'Find accounts likely to be the same person (by KYC / unionid / WeCom UserId / name / email prefix) and merge in bulk (super admin only)',
    '创建超级管理员账号': 'Create super admin account'
  };

  // 运行时追加英文词条（页面或后续模块可补充自己的字典）
  function addDict(obj) { if (obj) Object.keys(obj).forEach(function (k) { EN[k] = obj[k]; }); }

  // ---- 翻译 ----
  function t(s, vars) {
    if (s == null) return s;
    var key = String(s);
    var out;
    if (LANG === 'en') out = (EN.hasOwnProperty(key) ? EN[key] : key);
    else if (LANG === 'zh-TW') out = s2t(key);
    else out = key; // zh-CN
    if (vars) {
      Object.keys(vars).forEach(function (k) { out = out.split('{' + k + '}').join(vars[k]); });
    }
    return out;
  }

  // ---- DOM 遍历翻译器 ----
  var ORIG = typeof WeakMap !== 'undefined' ? new WeakMap() : null; // 节点→原始简中，保证切换语言从源翻译
  var CJK = /[一-鿿]/;
  var SKIP_TAGS = { SCRIPT: 1, STYLE: 1, TEXTAREA: 1, CODE: 1, PRE: 1, NOSCRIPT: 1 };
  var ATTRS = ['placeholder', 'title', 'aria-label'];
  function origText(node) {
    if (ORIG && ORIG.has(node)) return ORIG.get(node);
    var v = node.nodeValue;
    if (ORIG) ORIG.set(node, v);
    return v;
  }
  function translatable(src) { return src && CJK.test(src); }
  function skipEl(el) {
    while (el && el.nodeType === 1) {
      if (SKIP_TAGS[el.tagName]) return true;
      if (el.hasAttribute && el.hasAttribute('data-i18n-skip')) return true;
      el = el.parentNode;
    }
    return false;
  }
  function translateTextNode(node) {
    var src = origText(node);
    if (!translatable(src)) return;
    var trimmed = src.replace(/^\s+|\s+$/g, '');
    if (!trimmed) return;
    var lead = src.slice(0, src.indexOf(trimmed[0]));
    var tail = src.slice(src.lastIndexOf(trimmed[trimmed.length - 1]) + 1);
    var tr = t(trimmed);
    node.nodeValue = lead + tr + tail;
  }
  function translateAttrs(el) {
    for (var i = 0; i < ATTRS.length; i++) {
      var a = ATTRS[i];
      if (!el.hasAttribute(a)) continue;
      el._i18nAttr = el._i18nAttr || {};
      if (!(a in el._i18nAttr)) el._i18nAttr[a] = el.getAttribute(a);
      var src = el._i18nAttr[a];
      if (translatable(src)) el.setAttribute(a, t(src.replace(/^\s+|\s+$/g, '')));
    }
    // 按钮 / 提交框的 value
    if (el.tagName === 'INPUT' && (el.type === 'button' || el.type === 'submit')) {
      el._i18nAttr = el._i18nAttr || {};
      if (!('value' in el._i18nAttr)) el._i18nAttr.value = el.value;
      if (translatable(el._i18nAttr.value)) el.value = t(el._i18nAttr.value.replace(/^\s+|\s+$/g, ''));
    }
  }
  function applyI18n(root) {
    root = root || document.body;
    if (!root) return;
    if (root.nodeType === 1 && skipEl(root)) return;
    // 文本节点
    try {
      var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null, false);
      var batch = [], n;
      while ((n = walker.nextNode())) batch.push(n);
      batch.forEach(function (node) { if (!skipEl(node.parentNode)) translateTextNode(node); });
    } catch (_) {}
    // 属性
    try {
      var els = root.nodeType === 1 ? [root] : [];
      els = els.concat([].slice.call(root.querySelectorAll ? root.querySelectorAll('[placeholder],[title],[aria-label],input[type=button],input[type=submit]') : []));
      els.forEach(function (el) { if (!skipEl(el)) translateAttrs(el); });
    } catch (_) {}
  }

  // ---- 语言切换器 ----
  var LABEL = { 'zh-CN': '简体', 'zh-TW': '繁體', 'en': 'EN' };
  var FULL = { 'zh-CN': '简体中文', 'zh-TW': '繁體中文', 'en': 'English' };
  var switchers = [];
  function buildSwitcher(opts) {
    opts = opts || {};
    var wrap = document.createElement('div');
    wrap.className = 'lang-switch' + (opts.className ? ' ' + opts.className : '');
    wrap.setAttribute('data-i18n-skip', '');
    LANGS.forEach(function (l) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'lang-opt';
      b.setAttribute('data-lang', l);
      b.textContent = opts.full ? FULL[l] : LABEL[l];
      b.onclick = function () { setLang(l); };
      wrap.appendChild(b);
    });
    switchers.push(wrap);
    syncSwitcher(wrap);
    return wrap;
  }
  function syncSwitcher(wrap) {
    [].slice.call(wrap.querySelectorAll('.lang-opt')).forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-lang') === LANG);
    });
  }
  function updateSwitchers() { switchers.forEach(syncSwitcher); }
  function mountLangSwitcher(target, opts) {
    var el = typeof target === 'string' ? document.querySelector(target) : target;
    if (!el) return null;
    var sw = buildSwitcher(opts);
    el.appendChild(sw);
    return sw;
  }

  // 一页接入：挂切换器 + 翻一遍 + 作用域 MutationObserver（动态插入内容自动翻译）。
  // 适合无用户数据或用户数据区已标 data-i18n-skip 的页面。页面末尾调 I18N.autoInit() 即可。
  function autoInit(opts) {
    opts = opts || {};
    function go() {
      if (!document.body) return;
      if (!opts.noSwitcher) {
        var m = document.getElementById('lang-switch-mount');
        if (!m) {
          m = document.createElement('div');
          m.id = 'lang-switch-mount';
          m.setAttribute('data-i18n-skip', '');
          m.style.cssText = opts.switcherCss || 'position:fixed;top:12px;right:14px;z-index:9999';
          document.body.appendChild(m);
        }
        mountLangSwitcher(m, opts.switcherOpts);
      }
      applyI18n(document.body);
      if (opts.observe !== false) {
        try {
          var mo = new MutationObserver(function (ms) {
            for (var i = 0; i < ms.length; i++) {
              var mu = ms[i];
              if (mu.type !== 'childList') continue;
              for (var j = 0; j < mu.addedNodes.length; j++) {
                var nd = mu.addedNodes[j];
                if (nd.nodeType === 1) applyI18n(nd);
                else if (nd.nodeType === 3 && !skipEl(nd.parentNode)) translateTextNode(nd);
              }
            }
          });
          mo.observe(opts.observeRoot || document.body, { childList: true, subtree: true });
        } catch (_) {}
      }
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go);
    else go();
  }

  // 默认样式（各页可用 CSS 覆盖）
  function injectCss() {
    if (document.getElementById('i18n-css')) return;
    var s = document.createElement('style');
    s.id = 'i18n-css';
    s.textContent =
      '.lang-switch{display:inline-flex;gap:0;border:1px solid var(--bd,#d8dcd2);border-radius:3px;overflow:hidden;background:var(--sf,#fff);}' +
      '.lang-switch .lang-opt{flex:0 0 auto;width:auto;min-width:0;border:none;border-radius:0;background:none;cursor:pointer;font-family:inherit;font-size:12px;font-weight:500;padding:4px 9px;margin:0;color:var(--txm,#5a6355);line-height:1.6;white-space:nowrap;transition:background .15s,color .15s;border-left:1px solid var(--bd,#e3e7dd);}' +
      '.lang-switch .lang-opt:first-child{border-left:none;}' +
      '.lang-switch .lang-opt:hover{background:var(--sf2,#eef1e8);}' +
      '.lang-switch .lang-opt.active{background:var(--ac,#5a8a00);color:#fff;font-weight:600;}';
    (document.head || document.documentElement).appendChild(s);
  }

  // ---- 初始化 ----
  function init() {
    injectCss();
    try { document.documentElement.setAttribute('lang', LANG === 'en' ? 'en' : (LANG === 'zh-TW' ? 'zh-TW' : 'zh-CN')); } catch (_) {}
    if (LANG !== 'zh-CN') applyI18n(document.body);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  // ---- 导出 ----
  window.I18N = {
    t: t, s2t: s2t, getLang: getLang, setLang: setLang, langs: LANGS,
    applyI18n: applyI18n, translateTextNode: translateTextNode, skipEl: skipEl,
    mountLangSwitcher: mountLangSwitcher, autoInit: autoInit, addDict: addDict,
    FULL: FULL, LABEL: LABEL
  };
  window.t = t;
})();
