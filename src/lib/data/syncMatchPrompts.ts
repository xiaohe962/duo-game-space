import type { BuiltinSyncPrompt } from '@/lib/syncMatch/types';

/**
 * 60 道精选「默契同频」内置题库
 * - 4 个分类各 15 题：daily / romance / know_each_other / right_now
 * - 4 种题型均匀分布：binary (15) / four_choice (15) / slider (15) / word (15)
 */
export const BUILTIN_SYNC_PROMPTS: BuiltinSyncPrompt[] = [
  // ======================== 日常偏好 (daily) 15 题: 4b / 4f / 4s / 3w ========================
  { id: 'sm_d_b1', category: 'daily', prompt_type: 'binary', payload: { question: '周末醒来第一顿更想吃？', options: ['豆浆油条热包子', '煎蛋吐司冰美式'] } },
  { id: 'sm_d_b2', category: 'daily', prompt_type: 'binary', payload: { question: '买奶茶时的甜度阵营？', options: ['无糖 / 三分糖', '半糖 / 七分糖及以上'] } },
  { id: 'sm_d_b3', category: 'daily', prompt_type: 'binary', payload: { question: '点外卖的决策习惯？', options: ['吃过稳妥的老店', '必须盲盒尝鲜新店'] } },
  { id: 'sm_d_b4', category: 'daily', prompt_type: 'binary', payload: { question: '看电影偏好哪种氛围？', options: ['大银幕沉浸感', '窝在家里随时暂停'] } },

  { id: 'sm_d_f1', category: 'daily', prompt_type: 'four_choice', payload: { question: '如果今晚突然多出两小时自由时间，最想？', options: ['追剧/看电影', '逛超市买零食', '散步吹吹晚风', '直接躺平刷手机'] } },
  { id: 'sm_d_f2', category: 'daily', prompt_type: 'four_choice', payload: { question: '吃火锅绝对不能少的第一道菜？', options: ['肥牛/羊肉卷', '毛肚/黄喉', '响铃卷/豆皮', '鸭血/宽粉'] } },
  { id: 'sm_d_f3', category: 'daily', prompt_type: 'four_choice', payload: { question: '短途旅行选住处，最在意哪一点？', options: ['离地铁/景点近', '床品舒服隔音好', '房间好看适合拍照', '性价比高干净就行'] } },
  { id: 'sm_d_f4', category: 'daily', prompt_type: 'four_choice', payload: { question: '冰箱里最希望永远囤着什么？', options: ['冰可乐/气泡水', '酸奶与鲜水果', '冰淇淋甜品', '速冻饺子/泡面'] } },

  { id: 'sm_d_s1', category: 'daily', prompt_type: 'slider', payload: { question: '你对吃辣的承受力在什么位置？', min_label: '一丁点辣都不行', max_label: '变态辣也没问题' } },
  { id: 'sm_d_s2', category: 'daily', prompt_type: 'slider', payload: { question: '出门旅行你有多依赖提前做攻略？', min_label: '全凭当下随缘走', max_label: '精确到分钟排表' } },
  { id: 'sm_d_s3', category: 'daily', prompt_type: 'slider', payload: { question: '房间桌面稍微有点乱，你的忍耐度？', min_label: '必须立刻收拾整齐', max_label: '乱中有序完全无感' } },
  { id: 'sm_d_s4', category: 'daily', prompt_type: 'slider', payload: { question: '平时花钱时，冲动消费的倾向有多高？', min_label: '极度理性三思再买', max_label: '喜欢就立刻拿下' } },

  { id: 'sm_d_w1', category: 'daily', prompt_type: 'word', payload: { question: '说到「夜宵」，脑海里第一个蹦出来的食物？', placeholder: '输入一个短词' } },
  { id: 'sm_d_w2', category: 'daily', prompt_type: 'word', payload: { question: '最百搭、怎么吃都不腻的一种水果？', placeholder: '输入一个短词' } },
  { id: 'sm_d_w3', category: 'daily', prompt_type: 'word', payload: { question: '提到「夏天」最先想到的一样东西？', placeholder: '输入一个短词' } },

  // ======================== 恋爱脑洞 (romance) 15 题: 4b / 4f / 3s / 4w ========================
  { id: 'sm_r_b1', category: 'romance', prompt_type: 'binary', payload: { question: '如果有机会获得一种超能力，选哪个？', options: ['瞬移（想见立刻见）', '时间暂停（多赖一会）'] } },
  { id: 'sm_r_b2', category: 'romance', prompt_type: 'binary', payload: { question: '纪念日更期待哪种惊喜？', options: ['亲手写的小卡片/小手工', '一顿精心预订的约会大餐'] } },
  { id: 'sm_r_b3', category: 'romance', prompt_type: 'binary', payload: { question: '下雨天只有一把伞，更想？', options: ['一起挤着淋湿一半肩膀', '找家小店躲雨喝热饮'] } },
  { id: 'sm_r_b4', category: 'romance', prompt_type: 'binary', payload: { question: '如果一起开一家小店，更想开？', options: ['安静的社区咖啡/书店', '热闹的深夜食堂/小吃铺'] } },

  { id: 'sm_r_f1', category: 'romance', prompt_type: 'four_choice', payload: { question: '如果突然中了一笔小奖专门去玩，首选？', options: ['海岛发呆看日落', '雪山温泉慢旅行', '异国扫街狂吃美食', '主题乐园疯玩两天'] } },
  { id: 'sm_r_f2', category: 'romance', prompt_type: 'four_choice', payload: { question: '对方做哪件小事最容易让你一秒心动？', options: ['悄悄记住随口提过的喜好', '递过来刚刚好温度的水/外套', '认认真真夸你可爱或厉害', '哪怕很忙也先回一句报备'] } },
  { id: 'sm_r_f3', category: 'romance', prompt_type: 'four_choice', payload: { question: '穿越到电影世界里约会，最想去？', options: ['吉卜力的海边小镇', '赛博朋克霓虹夜市', '老欧洲石板路雨夜', '奇幻魔法城堡食堂'] } },
  { id: 'sm_r_f4', category: 'romance', prompt_type: 'four_choice', payload: { question: '如果家里将来养一只小动物，首选？', options: ['黏人小猫', '傻乐小狗', '安静小兔子/仓鼠', '先养好绿植再说'] } },

  { id: 'sm_r_s1', category: 'romance', prompt_type: 'slider', payload: { question: '理想相处中「各自独处」与「粘在一起」的比例？', min_label: '多点各自独处空间', max_label: '恨不得全天粘一起' } },
  { id: 'sm_r_s2', category: 'romance', prompt_type: 'slider', payload: { question: '你对「公开秀恩爱/发合照」的接受度？', min_label: '低调私藏不爱发', max_label: '超乐意大方分享' } },
  { id: 'sm_r_s3', category: 'romance', prompt_type: 'slider', payload: { question: '你内心有多期待「毫无征兆的小惊喜」？', min_label: '平淡踏实最安心', max_label: '超爱浪漫小惊喜' } },

  { id: 'sm_r_w1', category: 'romance', prompt_type: 'word', payload: { question: '如果用一种「天气」形容我们在一起的感觉？', placeholder: '输入一个短词' } },
  { id: 'sm_r_w2', category: 'romance', prompt_type: 'word', payload: { question: '最想和对方一起打卡的一座城市？', placeholder: '输入城市名' } },
  { id: 'sm_r_w3', category: 'romance', prompt_type: 'word', payload: { question: '说到「晚安前的小仪式」，最先想到？', placeholder: '输入一个短词' } },
  { id: 'sm_r_w4', category: 'romance', prompt_type: 'word', payload: { question: '如果把对方比作一种甜品/饮品？', placeholder: '输入一个短词' } },

  // ======================== 了解彼此 (know_each_other) 15 题: 3b / 4f / 4s / 4w ========================
  { id: 'sm_k_b1', category: 'know_each_other', prompt_type: 'binary', payload: { question: '吵架或有小情绪时，通常谁更倾向于先讲和？', options: ['立刻说开不冷战', '先各自冷静半小时'] } },
  { id: 'sm_k_b2', category: 'know_each_other', prompt_type: 'binary', payload: { question: '在人多的聚会里，能量变化通常是？', options: ['越聊越兴奋充电中', '待久了需要回家回血'] } },
  { id: 'sm_k_b3', category: 'know_each_other', prompt_type: 'binary', payload: { question: '收到长消息时更喜欢对方怎么发？', options: ['一条条连发有节奏', '一整段总结清清楚楚'] } },

  { id: 'sm_k_f1', category: 'know_each_other', prompt_type: 'four_choice', payload: { question: '遇到不开心的事，最希望另一半第一反应是？', options: ['先抱抱站我这边', '一起帮我分析解法', '带我吃顿好的转移注意力', '安静陪着别急着讲道理'] } },
  { id: 'sm_k_f2', category: 'know_each_other', prompt_type: 'four_choice', payload: { question: '哪种日常夸奖最戳中你？', options: ['你今天真好看', '有你在真的好安心', '这件事你做得太棒了', '你怎么这么懂我呀'] } },
  { id: 'sm_k_f3', category: 'know_each_other', prompt_type: 'four_choice', payload: { question: '平时作息更接近哪一种生物？', options: ['早起精神百倍小鸟', '晚上灵感爆棚猫头鹰', '中午起床慢热树懒', '随任务切换变形虫'] } },
  { id: 'sm_k_f4', category: 'know_each_other', prompt_type: 'four_choice', payload: { question: '朋友眼里的你最像哪类担当？', options: ['情绪稳定倾听者', '气氛活跃开心果', '靠谱规划执行官', '偶尔迷糊可爱鬼'] } },

  { id: 'sm_k_s1', category: 'know_each_other', prompt_type: 'slider', payload: { question: '你觉得自己在大事上的决策风格偏向？', min_label: '直觉感受优先', max_label: '理性利弊分析' } },
  { id: 'sm_k_s2', category: 'know_each_other', prompt_type: 'slider', payload: { question: '平时手机电量掉到多少会开始焦虑？', min_label: '50%就开始找充电宝', max_label: '剩3%依然淡定' } },
  { id: 'sm_k_s3', category: 'know_each_other', prompt_type: 'slider', payload: { question: '遇到尴尬社死现场，你的恢复速度？', min_label: '睡前还要回味三天', max_label: '三秒翻篇自己先笑' } },
  { id: 'sm_k_s4', category: 'know_each_other', prompt_type: 'slider', payload: { question: '你有多依赖「提前报备行程」的安全感？', min_label: '不用事事报备', max_label: '随时知道才踏实' } },

  { id: 'sm_k_w1', category: 'know_each_other', prompt_type: 'word', payload: { question: '用两个字形容对方最明显的一个优点？', placeholder: '如：温柔、靠谱' } },
  { id: 'sm_k_w2', category: 'know_each_other', prompt_type: 'word', payload: { question: '对方最容易被哄好的一个关键词？', placeholder: '输入一个短词' } },
  { id: 'sm_k_w3', category: 'know_each_other', prompt_type: 'word', payload: { question: '最适合作为你们共同口头禅的一句话或词？', placeholder: '输入一个短词' } },
  { id: 'sm_k_w4', category: 'know_each_other', prompt_type: 'word', payload: { question: '用一种小动物来形容现在的自己？', placeholder: '如：小猫、水豚' } },

  // ======================== 此刻状态 (right_now) 15 题: 4b / 3f / 4s / 4w ========================
  { id: 'sm_n_b1', category: 'right_now', prompt_type: 'binary', payload: { question: '此刻你的状态更接近？', options: ['想找点好玩的闹一闹', '想安静歇着放空'] } },
  { id: 'sm_n_b2', category: 'right_now', prompt_type: 'binary', payload: { question: '如果现在马上能出门，更想去？', options: ['热气腾腾的餐厅', '人少的公园或海边'] } },
  { id: 'sm_n_b3', category: 'right_now', prompt_type: 'binary', payload: { question: '今天对你的友好程度？', options: ['还不错蛮顺心的', '有点折腾需要充充电'] } },
  { id: 'sm_n_b4', category: 'right_now', prompt_type: 'binary', payload: { question: '接下来一小时更适合？', options: ['继续再刷几题', '去喝水伸个懒腰'] } },

  { id: 'sm_n_f1', category: 'right_now', prompt_type: 'four_choice', payload: { question: '现在最想立刻出现在手边的补给？', options: ['冰爽饮料/奶茶', '香喷喷的热乎饭菜', '软绵绵的枕头毯子', '对方的一个大拥抱'] } },
  { id: 'sm_n_f2', category: 'right_now', prompt_type: 'four_choice', payload: { question: '给今天的脑子配一首背景音乐，会是？', options: ['轻快流行歌', '舒缓纯音乐/白噪音', '燃一点的摇滚/电音', '静音模式最舒服'] } },
  { id: 'sm_n_f3', category: 'right_now', prompt_type: 'four_choice', payload: { question: '如果现在能一键瞬移，最想去的地方？', options: ['温暖被窝里', '夜市小吃摊', '海边沙滩上', '对方身边'] } },

  { id: 'sm_n_s1', category: 'right_now', prompt_type: 'slider', payload: { question: '给此刻的「电量 / 精力」打个分？', min_label: '快没电躺平', max_label: '满血活力拉满' } },
  { id: 'sm_n_s2', category: 'right_now', prompt_type: 'slider', payload: { question: '此刻你的「饥饿指数」有多高？', min_label: '饱到不想动', max_label: '能吃下一头牛' } },
  { id: 'sm_n_s3', category: 'right_now', prompt_type: 'slider', payload: { question: '此刻有多想立刻见到对方？', min_label: '佛系慢慢见', max_label: '一秒都等不了' } },
  { id: 'sm_n_s4', category: 'right_now', prompt_type: 'slider', payload: { question: '你觉得下一题我们能猜中彼此的把握有多大？', min_label: '完全没底', max_label: '稳稳拿捏' } },

  { id: 'sm_n_w1', category: 'right_now', prompt_type: 'word', payload: { question: '用一个词总结今天的心情？', placeholder: '输入一个短词' } },
  { id: 'sm_n_w2', category: 'right_now', prompt_type: 'word', payload: { question: '此刻最想吃的一样东西？', placeholder: '输入一个短词' } },
  { id: 'sm_n_w3', category: 'right_now', prompt_type: 'word', payload: { question: '此时此刻脑海里闪过的第一个颜色？', placeholder: '输入一个颜色' } },
  { id: 'sm_n_w4', category: 'right_now', prompt_type: 'word', payload: { question: '如果现在就能睡去，最想梦到什么？', placeholder: '输入一个短词' } },
];
