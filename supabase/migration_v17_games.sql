-- v17 · 在 v12（房间 AI、海龟汤）、v13、v14 之后运行。
-- 以下由同一事务完成。旧的完成记录保留，切勿单独重放较早版本的授权语句。
BEGIN;

-- 折纸：沿用 v14 的段落隔离和行锁，撤回时同时返回完整可见状态、恢复换卡次数。
ALTER TABLE public.fold_story_lines ADD COLUMN IF NOT EXISTS twist_rerolls smallint NOT NULL DEFAULT 0;
REVOKE INSERT, UPDATE, DELETE ON public.fold_story_sessions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.submit_fold_line(uuid,text,text,text,text),
  public.undo_last_fold_line(uuid,text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.start_fold_story(p_room_code text,p_mode text,p_blind boolean,p_theme text,p_lines int)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  slot text := public.get_fold_room_slot(p_room_code);
  sid uuid;
BEGIN
  IF slot IS NULL THEN RAISE EXCEPTION '无权访问该房间'; END IF;
  INSERT INTO public.fold_story_sessions(room_code, mode, classic_blind_all, theme, target_lines,
      current_turn_slot, created_by_slot)
    VALUES (p_room_code,p_mode,p_mode='classic_slots' AND p_blind,p_theme,p_lines,slot,slot)
    RETURNING id INTO sid;
  RETURN public.get_fold_story_state(sid,slot);
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION '已有进行中的故事，请刷新后继续';
END;
$$;

CREATE OR REPLACE FUNCTION public.play_fold_turn(p_session_id uuid,p_version timestamptz,p_action text,p_text text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  s public.fold_story_sessions%ROWTYPE;
  slot text;
  n int;
  res jsonb;
  nick text;
BEGIN
  SELECT * INTO s FROM public.fold_story_sessions WHERE id=p_session_id FOR UPDATE;
  slot := public.get_fold_room_slot(s.room_code);
  IF slot IS NULL OR s.status <> 'writing' THEN RAISE EXCEPTION '本局已结束或不在此房间'; END IF;
  IF s.updated_at IS DISTINCT FROM p_version THEN RAISE EXCEPTION '对方已操作，请确认最新进度后再试'; END IF;
  IF p_action='abandon' THEN
    UPDATE public.fold_story_sessions SET status='abandoned',ended_at=now(),updated_at=now() WHERE id=s.id;
    RETURN NULL;
  ELSIF p_action='undo' THEN
    SELECT twist_rerolls INTO n FROM public.fold_story_lines WHERE session_id=s.id AND line_index=s.current_line_count;
    res := public.undo_last_fold_line(s.id,slot);
    UPDATE public.fold_story_sessions SET pending_twist_rerolls=COALESCE(n,0) WHERE id=s.id;
    RETURN public.get_fold_story_state(s.id,slot) || (res - 'session');
  END IF;
  IF s.current_turn_slot<>slot THEN RAISE EXCEPTION '当前轮到对方'; END IF;
  IF p_action='twist' THEN
    IF s.pending_twist_rerolls>=1 OR length(trim(COALESCE(p_text,''))) NOT BETWEEN 1 AND 120
       OR p_text=s.pending_twist_card THEN RAISE EXCEPTION '本轮不能再次换卡'; END IF;
    UPDATE public.fold_story_sessions SET pending_twist_card=p_text,
      pending_twist_rerolls=CASE WHEN s.pending_twist_card IS NULL THEN 0 ELSE 1 END,
      updated_at=clock_timestamp() WHERE id=s.id;
    RETURN public.get_fold_story_state(s.id,slot);
  ELSIF p_action='submit' THEN
    SELECT CASE WHEN slot='host' THEN host_nickname ELSE guest_nickname END INTO nick
    FROM public.couple_rooms WHERE code=s.room_code;
    res := public.submit_fold_line(s.id,slot,nick,p_text,s.pending_twist_card);
    UPDATE public.fold_story_lines SET twist_rerolls=s.pending_twist_rerolls
      WHERE session_id=s.id AND line_index=s.current_line_count+1;
    RETURN res;
  END IF;
  RAISE EXCEPTION '未知操作';
END;
$$;

REVOKE ALL ON FUNCTION public.start_fold_story(text,text,boolean,text,int),
  public.play_fold_turn(uuid,timestamptz,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.start_fold_story(text,text,boolean,text,int),
  public.play_fold_turn(uuid,timestamptz,text,text) TO authenticated;

-- 海龟汤。私表不参与订阅，旧局先存完整快照再移除公开列中的答案。
CREATE TABLE IF NOT EXISTS public.turtle_builtin_bank(
  id text PRIMARY KEY, soup_type text NOT NULL, snapshot jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS public.turtle_private_sessions(
  session_id uuid PRIMARY KEY REFERENCES public.turtle_soup_sessions(id) ON DELETE CASCADE,
  snapshot jsonb NOT NULL,
  request_id uuid, actor uuid, action text, content text
);
ALTER TABLE public.turtle_builtin_bank ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.turtle_private_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.turtle_builtin_bank, public.turtle_private_sessions FROM PUBLIC,anon,authenticated;
INSERT INTO public.turtle_builtin_bank(id,soup_type,snapshot) VALUES
  ('ts_clear_1','clear',$q${"title":"雨天的电梯","surface":"阿明每次坐电梯回家，只要下雨天都会直接按自家所在的高楼层，晴天却只能按到低楼层再走楼梯上去。为什么？","bottom":"阿明身材比较矮小，手臂直接够不到自家高楼层的按钮。下雨天他会随身携带长柄雨伞，正好能用伞尖够到高楼层按钮；晴天没带伞时只能按自己够得到的低楼层，再爬楼梯回家。","key_points":[{"id":1,"text":"阿明身高较低，手臂直接够不到自家楼层按钮"},{"id":2,"text":"他平时只能借助长柄工具延长手臂距离"},{"id":3,"text":"雨天会随身带伞辅助按按钮"}]}$q$::jsonb),
  ('ts_clear_2','clear',$q${"title":"没湿的头发","surface":"暴雨倾盆，一个男人没有打伞也没有戴帽子，走出大楼步行了二十分钟回家，全身都湿透了，唯独一根头发也没湿。为什么？","bottom":"这个男人是一个光头，本来就没有头发，自然不会有湿头发。","key_points":[{"id":1,"text":"男人并没有用任何雨具遮挡头部"},{"id":2,"text":"雨水确实淋到了他的头部"},{"id":3,"text":"他是光头，没有头发"}]}$q$::jsonb),
  ('ts_clear_3','clear',$q${"title":"半夜的敲门声","surface":"小周一个人住在酒店房间，半夜突然有人急促敲门。他打开门后，对方满脸歉意地说「抱歉敲错了」，随后匆匆离开。小周却立刻锁好门报了警。为什么？","bottom":"小周觉得不对劲：如果对方真以为这是自己房间，根本不会先敲门而是直接刷房卡开门；深夜故意敲门且看到有人就道歉离开，很可能是在踩点试探房间是否有人好行窃。","key_points":[{"id":1,"text":"陌生人声称自己敲错门了"},{"id":2,"text":"人回自己酒店房间通常会刷卡，而不是先急促敲门"},{"id":3,"text":"对方可能在试探屋内是否有人以便行窃"}]}$q$::jsonb),
  ('ts_clear_4','clear',$q${"title":"双倍小费","surface":"老林是一家小餐馆的常客，平时每次都会给服务员 10 块钱小费。这天他点了一模一样的菜，吃完却只放了 1 块钱硬币就走了，服务员非但没生气，还高兴地笑着送他出门。为什么？","bottom":"老林前一天借了服务员 99 块现金买菜，这天照常付完饭钱后，提前通过手机转账还了 109 块（已含当天 10 块小费）。临走留在桌上的 1 块钱硬币，其实是服务员昨天掉在他车座底下的幸运硬币。","key_points":[{"id":1,"text":"桌上的 1 块钱硬币不是当天的全部小费"},{"id":2,"text":"老林已经用别的方式给了小费或更多报酬"},{"id":3,"text":"这枚硬币对服务员有特殊意义或物归原主"}]}$q$::jsonb),
  ('ts_clear_5','clear',$q${"title":"不肯下车的乘客","surface":"公交车到达终点站，所有人都下车了，司机却发现最后一排还坐着一位清醒的年轻人不肯起身。司机走近一看，反而笑着对他说「你慢慢坐，我一会儿再开」。为什么？","bottom":"这位年轻人是这辆公交车的下一班轮班司机，刚才一直坐车跟车到终点站交接班。他本来就要等这一班收完尾、休息几分钟后自己把车开走。","key_points":[{"id":1,"text":"年轻人身体正常，不是醉酒或晕倒"},{"id":2,"text":"他并不是普通乘客，而与公交车运营有关"},{"id":3,"text":"他是来终点站接班的司机"}]}$q$::jsonb),
  ('ts_red_1','red',$q${"title":"深夜的合照","surface":"阿琳独自租住在老式公寓里。睡前她随手在床头自拍了一张发朋友圈，几分钟后好友疯狂打电话让她立刻离开房间。阿琳却觉得照片里除了自己什么都没有。为什么？","bottom":"照片背景里半开的衣柜门缝中，露出了半只正盯着床边的眼睛。阿琳在昏暗光线下只顾着看自己没注意到，好友放大照片后一眼发现了藏在衣柜里的陌生人。","key_points":[{"id":1,"text":"照片里拍到了异常的细节，但阿琳自己没注意到"},{"id":2,"text":"异常出现在她身后的房间背景中"},{"id":3,"text":"衣柜或暗处躲着一个陌生人"}]}$q$::jsonb),
  ('ts_red_2','red',$q${"title":"多余的脚步声","surface":"小陈晚上停电后摸黑走上六楼，整栋楼一片漆黑。他每走一级台阶，都清楚地听到身后跟着一级脚步声。他以为是邻居，便加速跑到家门口快速反锁。第二天清晨，警察却敲开了他的门。为什么？","bottom":"那栋楼昨晚并没有其他邻居上楼，小陈身后跟着的是一个摸黑尾随的陌生人。小陈误以为是回音没回头，反锁好门就睡下了；是楼下邻居发现小陈家门口蹲着一个拿工具的可疑男子而报了警，清晨警察上门核实他的安全并调取监控。","key_points":[{"id":1,"text":"身后的脚步声不是回音，而是真实存在的人"},{"id":2,"text":"有人摸黑尾随小陈到了家门口"},{"id":3,"text":"邻居发现异常报警，警察早晨上门核实情况"}]}$q$::jsonb),
  ('ts_red_3','red',$q${"title":"双胞胎的体检","surface":"哥哥和弟弟是一对长相一模一样的双胞胎。弟弟性格沉稳，哥哥爱开玩笑。一次意外后，只剩一个人活了下来并回到家中，妻子每天照顾他。几个月后，妻子在整理抽屉时发现了一张旧体检单，瞬间浑身发冷。为什么？","bottom":"体检单显示哥哥是左撇子且左肩有一道童年手术留下的隐蔽旧伤（或稀有血型），而一直生活在家里的「哥哥」其实是弟弟假冒的——当初意外发生时死的是哥哥，弟弟为了逃避债务或独占家产冒充了哥哥的身份。","key_points":[{"id":1,"text":"幸存者并非妻子以为的那个人"},{"id":2,"text":"双胞胎在意外后发生了身份互换或冒充"},{"id":3,"text":"旧体检单上的生理特征暴露了他的真实身份"}]}$q$::jsonb),
  ('ts_red_4','red',$q${"title":"倒走的挂钟","surface":"探长走进案发现场，墙上的挂钟停在了晚上八点整。死者的日记本却清清楚楚地写着「晚上九点半，我刚泡好一杯热茶，门铃响了」。探长看了一眼桌上的茶杯和挂钟，立刻断定日记本是伪造的。为什么？","bottom":"整栋楼在晚上八点整发生全楼停电，插电的挂钟和电水壶同时停止工作，九点半根本不可能烧水泡出热茶。日记本中关于「九点半泡热茶」的内容是凶手为了混淆死亡时间而事后伪造的。","key_points":[{"id":1,"text":"挂钟停止的时间与全楼停电时间一致"},{"id":2,"text":"停电后电水壶无法烧水泡热茶"},{"id":3,"text":"日记本中九点半的时间是凶手事后伪造的"}]}$q$::jsonb),
  ('ts_red_5','red',$q${"title":"永远响着的闹钟","surface":"独居的老人每天早上七点都会给儿女发一条早安消息。这天早晨儿女照常收到了一条「早安」，可下午物业上门检修时，却发现老人已经在家中离世两天了。为什么？","bottom":"老人两天前离世后，他的手机依然按之前设置好的「每日 7:00 定时发送」功能自动给儿女发出了一条早安消息。","key_points":[{"id":1,"text":"发消息的人并不是当天清醒着的老人"},{"id":2,"text":"早安消息是由手机设备自动触发发出的"},{"id":3,"text":"老人事前设置了定时发送功能"}]}$q$::jsonb),
  ('ts_black_1','black',$q${"title":"完美雕塑","surface":"一位籍籍无名的雕塑家突然展出了一尊栩栩如生的人像，毛孔与发丝都逼真得令人窒息，一夜成名。但没过多久，博物馆馆长在深夜检查温湿度后立刻报了警。为什么？","bottom":"雕塑家长期找不到满意的模特，竟在暗地里谋害了失踪的访客，在外部浇筑了石膏与树脂涂层将真人伪装成雕塑。馆长深夜靠近时发现「雕塑」因高温出现了异常渗液与腐坏气味。","key_points":[{"id":1,"text":"这尊雕塑并不是用普通石膏或陶土从零雕刻而成的"},{"id":2,"text":"雕塑内部藏有一名失踪的受害者"},{"id":3,"text":"异常渗液或气味让馆长发现了真相"}]}$q$::jsonb),
  ('ts_black_2','black',$q${"title":"特殊的肉汤","surface":"一名船员在海难后漂流到孤岛，同伴为了救他熬了一锅浓肉汤说那是海鸥肉，他喝完后捡回了一条命。回到城里后，他好奇地去餐厅点了一道正宗的海鸥肉，只吃了一口便崩溃大哭。为什么？","bottom":"海鸥肉的味道与当年在孤岛上喝到的肉汤完全不同。船员瞬间明白，当年在毫无食物的孤岛上，所谓的海鸥肉其实是已遇难的同伴的肉。","key_points":[{"id":1,"text":"孤岛上根本没有真正的海鸥肉"},{"id":2,"text":"餐厅正宗海鸥肉的味道揭穿了当年同伴的谎言"},{"id":3,"text":"他在不知情下喝下了用遇难同伴熬成的汤"}]}$q$::jsonb),
  ('ts_black_3','black',$q${"title":"安静的地下室","surface":"男人买下了一栋便宜得离谱的旧别墅，前任房东临走时反复叮嘱「千万别在半夜打开地下室的排水阀」。男人忍了三个月，终于在某晚好奇地拧开了阀门，次日便崩溃搬走了。为什么？","bottom":"地下室墙后和排水管道连着一处被密封的暗格，前任房东曾把一具受害者遗体藏在那里并用化学药剂掩盖；男人拧开排水阀后，涌出的不再是清水，而是混杂着发丝与异物的暗红污液。","key_points":[{"id":1,"text":"前任房东低价急售是为了隐瞒秘密"},{"id":2,"text":"排水管道连通着隐藏着犯罪痕迹的暗格"},{"id":3,"text":"拧开阀门后流出了血水与人类残留物"}]}$q$::jsonb),
  ('ts_black_4','black',$q${"title":"遗嘱里的画","surface":"富豪去世后把价值连城的古堡留给了侄子，只要求侄子把书房里那幅挂了二十年的风景画按原样挂着、绝对不能拆开背板。三年后古堡漏水，侄子不得不换画框，却在看到背板夹层后脸色惨白。为什么？","bottom":"画框背板里封存着一段泛黄的日记与凶器——原来当年富豪的兄弟并非意外失踪，而是被富豪害死后夺走了家产，画里藏着富豪二十年来亲手记录的罪证与忏悔。","key_points":[{"id":1,"text":"画框背板后面藏着富豪不想被人发现的东西"},{"id":2,"text":"该物件与多年前的一起失踪或谋杀案有关"},{"id":3,"text":"富豪正是当年夺产害人的真凶"}]}$q$::jsonb),
  ('ts_black_5','black',$q${"title":"失灵的门铃","surface":"连环失踪案发生后，警察排查到一栋整洁的公寓楼。屋主热情地倒茶配合，丝毫没有破绽。正当警察准备离开时，门外外卖员按了一声门铃，警察听完门铃声后立刻掏出手铐逮捕了屋主。为什么？","bottom":"失踪者就藏在公寓卧室的隔音暗格里。屋主平时故意把电视/音响开得很大来掩盖屋内的动静；门铃声响起并触发屋内短暂静音的那一秒，警察清晰听见里面传来了急促的三短三长（SOS）金属敲击求救声。","key_points":[{"id":1,"text":"屋主并非清白，失踪者就在公寓内"},{"id":2,"text":"平时屋主利用背景声音掩盖了动静"},{"id":3,"text":"门铃响起的一瞬间，警察听到了屋内的求救声"}]}$q$::jsonb),
  ('ts_couple_1','couple',$q${"title":"多买的一杯奶茶","surface":"阿柚明明最讨厌喝芋泥奶茶，可她每天下班都会固定在楼下买两杯全糖芋泥波波提回家，第二天早上一滴不剩。男友小禾以为她偷偷变了口味，直到周五提前回家才红了脸。为什么？","bottom":"阿柚自己根本一口没喝：一杯是给嘴上说减肥其实超爱喝芋泥波波的小禾当宵夜的，另一杯放进冰箱留着让他第二天早上带去公司喝。周五小禾提前回家，恰好撞见阿柚正认真叮嘱店员「少冰全糖，他胃怕凉」。","key_points":[{"id":1,"text":"阿柚买这两杯奶茶都不是给自己喝的"},{"id":2,"text":"两杯都是特意为怕长胖又爱喝的小禾准备的"},{"id":3,"text":"店员前的细节叮嘱让小禾发现了她的用心"}]}$q$::jsonb),
  ('ts_couple_2','couple',$q${"title":"消失的零钱","surface":"两人约定把口袋里的零钱全放进客厅的玻璃罐当旅行基金。半年后男方偷偷数了数，发现总数比自己估算的整整少了两千块，气鼓鼓地去问女方，结果女方笑着打开手机让他看了一个页面，他立刻抱住了她。为什么？","bottom":"女方并不是偷偷花掉了这笔钱，而是每隔一段时间就把零钱存进了一个专门绑定「两周年海岛旅行」的定期/心愿攒钱账户，不仅一分没少，还多赚了利息并订好了特价机票。","key_points":[{"id":1,"text":"消失的钱没有被乱花掉"},{"id":2,"text":"女方把钱转移到了银行心愿账户或理财里"},{"id":3,"text":"这些钱依然用于两人的共同旅行计划（并准备了惊喜）"}]}$q$::jsonb),
  ('ts_couple_3','couple',$q${"title":"每天晚十分钟的闹钟","surface":"女方一直有个怪习惯：每天早上都会在男方的闹钟响完十分钟后再悄悄设一个自己的闹钟，可是她明明比男方晚出门一小时。男方以为她赖床，后来才发现真相很暖。为什么？","bottom":"男方有起床气而且经常按掉闹钟继续睡过头；女方特意在十分钟后设一个轻柔闹钟提醒自己醒来帮他确认有没有起、顺手递一杯温水和早饭，等他平安出门后再继续睡回笼觉。","key_points":[{"id":1,"text":"这个闹钟不是为了女方自己早起出门"},{"id":2,"text":"男方有按掉闹钟睡过头的习惯"},{"id":3,"text":"女方是为了在十分钟后确认男方起床并照顾他"}]}$q$::jsonb),
  ('ts_couple_4','couple',$q${"title":"总写错的名字","surface":"恋爱第一年，两人常去一家安静的咖啡馆。咖啡师每次都会在杯套上写下他们的昵称，可几乎每次都会把男方的名字少写一画。男方每次都会认真指出来，女方却笑而不语。纪念日那天，男方把一排杯套拼在一起才恍然大悟。为什么？","bottom":"女方提前和咖啡师串通好了，一年来每次故意漏写的那一画按顺序排起来，刚好是一句藏在笔画里的告白短句或求婚暗号（如「嫁给我吧」或纪念日密码）。","key_points":[{"id":1,"text":"杯套上的错字并非咖啡师粗心失误"},{"id":2,"text":"这是女方提前和咖啡师悄悄安排的纪念日惊喜"},{"id":3,"text":"漏掉的笔画或字拼起来藏着告白暗号"}]}$q$::jsonb),
  ('ts_couple_5','couple',$q${"title":"永远输掉的猜拳","surface":"两个人决定用石头剪刀布来分配每天谁洗碗、谁倒垃圾。奇怪的是，半年来男生连续赢了四十多次，直到有一天女生不小心感冒发烧，男生第一次连续输了五把，女生笑得眼眶都红了。为什么？","bottom":"他们规定的规则其实是「赢的人承包家务」。男生每次都在悄悄观察女生的出拳习惯，故意赢下比赛好主动包揽洗碗和倒垃圾；女生发烧那天，男生怕她还要逞强，干脆故意连输五把，只想让她安心躺着休息并开心一回。","key_points":[{"id":1,"text":"猜拳输赢的规则并非「谁输谁干活」"},{"id":2,"text":"男生平时故意赢下比赛是为了主动包揽家务"},{"id":3,"text":"女生生病时他故意连输，是想逗她开心并照顾她"}]}$q$::jsonb)
ON CONFLICT(id) DO UPDATE SET soup_type=excluded.soup_type,snapshot=excluded.snapshot;

ALTER TABLE public.turtle_soup_sessions ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS ai_busy_until timestamptz;
ALTER TABLE public.turtle_soup_custom_puzzles ADD COLUMN IF NOT EXISTS owner_id uuid REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.turtle_soup_custom_puzzles ALTER COLUMN owner_id SET DEFAULT auth.uid();
-- 旧题只有昵称，无法可靠认领。保留出题和游玩，旧题只读。
INSERT INTO public.turtle_private_sessions(session_id,snapshot)
SELECT id,puzzle_snapshot FROM public.turtle_soup_sessions WHERE puzzle_snapshot ? 'bottom'
ON CONFLICT(session_id) DO NOTHING;
ALTER TABLE public.turtle_soup_sessions REPLICA IDENTITY DEFAULT;
UPDATE public.turtle_soup_sessions SET puzzle_snapshot=jsonb_build_object(
  'title',puzzle_snapshot->>'title','surface',puzzle_snapshot->>'surface',
  'point_count',CASE WHEN jsonb_typeof(puzzle_snapshot->'key_points')='array'
  THEN jsonb_array_length(puzzle_snapshot->'key_points') ELSE 0 END
) WHERE puzzle_snapshot ? 'bottom' OR puzzle_snapshot ? 'key_points';

-- 已有并发双开只归档旧记录，无删行。旧单人局若无可靠身份则不自动恢复。
WITH ordered AS (
 SELECT id, row_number() OVER (PARTITION BY room_code, CASE WHEN mode='solo_ai' THEN created_by END,
      (mode='solo_ai') ORDER BY created_at DESC,id DESC) AS rn
 FROM public.turtle_soup_sessions WHERE status='playing' AND archived_at IS NULL
)
UPDATE public.turtle_soup_sessions s SET archived_at=now() FROM ordered o
WHERE s.id=o.id AND (o.rn>1 OR (s.mode='solo_ai' AND s.created_by IS NULL));
CREATE UNIQUE INDEX IF NOT EXISTS uq_turtle_active_pair ON public.turtle_soup_sessions(room_code)
  WHERE mode<>'solo_ai' AND status='playing' AND archived_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_turtle_active_solo ON public.turtle_soup_sessions(room_code,created_by)
  WHERE mode='solo_ai' AND status='playing' AND archived_at IS NULL;

REVOKE INSERT, UPDATE, DELETE ON public.turtle_soup_sessions, public.turtle_soup_messages FROM PUBLIC,anon,authenticated;
DROP POLICY IF EXISTS turtle_soup_sessions_select ON public.turtle_soup_sessions;
CREATE POLICY turtle_soup_sessions_select ON public.turtle_soup_sessions FOR SELECT TO authenticated
  USING (public.is_pair_room_member(room_code) AND (mode<>'solo_ai' OR created_by=auth.uid()));
DROP POLICY IF EXISTS turtle_soup_messages_select ON public.turtle_soup_messages;
CREATE POLICY turtle_soup_messages_select ON public.turtle_soup_messages FOR SELECT TO authenticated
  USING (EXISTS(SELECT 1 FROM public.turtle_soup_sessions s WHERE s.id=session_id AND s.room_code=turtle_soup_messages.room_code));
DROP POLICY IF EXISTS turtle_soup_custom_puzzles_select ON public.turtle_soup_custom_puzzles;
DROP POLICY IF EXISTS turtle_soup_custom_puzzles_insert ON public.turtle_soup_custom_puzzles;
DROP POLICY IF EXISTS turtle_soup_custom_puzzles_update ON public.turtle_soup_custom_puzzles;
DROP POLICY IF EXISTS turtle_soup_custom_puzzles_delete ON public.turtle_soup_custom_puzzles;
DROP POLICY IF EXISTS turtle_author ON public.turtle_soup_custom_puzzles;
CREATE POLICY turtle_author ON public.turtle_soup_custom_puzzles FOR ALL TO authenticated
  USING (public.is_pair_room_member(room_code) AND owner_id=auth.uid())
  WITH CHECK (public.is_pair_room_member(room_code) AND owner_id=auth.uid());
ALTER TABLE public.turtle_soup_custom_puzzles REPLICA IDENTITY DEFAULT;

CREATE OR REPLACE FUNCTION public.turtle_puzzle_catalog(p_room_code text)
RETURNS SETOF jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT CASE WHEN owner_id=auth.uid() THEN to_jsonb(p)
    ELSE (to_jsonb(p)-'bottom'-'key_points'-'owner_id') || jsonb_build_object('point_count',jsonb_array_length(key_points)) END
 FROM public.turtle_soup_custom_puzzles p
 WHERE room_code=p_room_code AND public.is_pair_room_member(p_room_code)
 ORDER BY created_at DESC;
$$;

CREATE OR REPLACE FUNCTION public.turtle_current(p_room_code text,p_session_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  s public.turtle_soup_sessions%ROWTYPE;
  slot text := public.get_sync_room_slot(p_room_code);
  preferred_solo boolean;
BEGIN
  IF slot IS NULL THEN RETURN NULL; END IF;
  -- Follow the latest round of the selected mode. An old results page must
  -- not pin the other partner to a finished game after a new game starts.
  SELECT mode='solo_ai' INTO preferred_solo FROM public.turtle_soup_sessions
    WHERE id=p_session_id AND room_code=p_room_code AND (mode<>'solo_ai' OR created_by=auth.uid());
  SELECT * INTO s FROM public.turtle_soup_sessions
    WHERE room_code=p_room_code AND archived_at IS NULL AND (mode<>'solo_ai' OR created_by=auth.uid())
    ORDER BY ((mode='solo_ai')=preferred_solo) DESC,
      (status='playing') DESC, created_at DESC,id DESC LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF s.status<>'playing' OR (s.mode='human_host' AND slot=s.host_slot) THEN
    SELECT snapshot INTO s.puzzle_snapshot FROM public.turtle_private_sessions WHERE session_id=s.id;
  END IF;
  RETURN to_jsonb(s);
END;
$$;

-- 两个入口共用同一个开局事务。直接由用户调用的入口不能自带汤底。
CREATE OR REPLACE FUNCTION public.turtle_ai_start(p_uid uuid,p_options jsonb,p_snapshot jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  room text := p_options->>'roomCode';
  kind text := p_options->>'mode';
  src text := p_options->>'puzzleSource';
  pid text := p_options->>'puzzleId';
  typ text := p_options->>'soupType';
  prev_id uuid := (p_options->>'previousSessionId')::uuid;
  host text := CASE WHEN kind='human_host' THEN p_options->>'hostSlot' END;
  slot text;
  s public.turtle_soup_sessions%ROWTYPE;
BEGIN
  SELECT CASE WHEN r.host_account_id=p_uid THEN 'host' WHEN r.guest_account_id=p_uid THEN 'guest' END
  INTO slot FROM public.couple_rooms r WHERE code=room FOR UPDATE;
  IF slot IS NULL OR (kind='human_host' AND host IS NULL) THEN RAISE EXCEPTION '房间或角色已变化'; END IF;
  IF src='builtin' THEN
    SELECT b.snapshot INTO p_snapshot FROM public.turtle_builtin_bank b WHERE b.id=pid AND b.soup_type=typ;
  ELSIF src='custom' THEN
    SELECT jsonb_build_object('title',p.title,'surface',p.surface,'bottom',p.bottom,'key_points',p.key_points)
      INTO p_snapshot FROM public.turtle_soup_custom_puzzles p
      WHERE p.id=pid::uuid AND p.room_code=room AND p.soup_type=typ;
  END IF;
  IF nullif(trim(p_snapshot->>'bottom'),'') IS NULL OR jsonb_array_length(p_snapshot->'key_points') IS NOT DISTINCT FROM 0
     OR jsonb_typeof(p_snapshot->'key_points') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION '题目不可用'; END IF;
  SELECT * INTO s FROM public.turtle_soup_sessions WHERE room_code=room AND status='playing' AND archived_at IS NULL
    AND ((kind='solo_ai' AND mode='solo_ai' AND created_by=p_uid) OR (kind<>'solo_ai' AND mode<>'solo_ai')) FOR UPDATE;
  IF FOUND THEN
    IF s.id IS DISTINCT FROM prev_id OR s.ai_busy_until>now() THEN
      RAISE EXCEPTION '已有进行中的对局，请先继续或等待裁判完成';
    END IF;
    UPDATE public.turtle_soup_sessions SET archived_at=now() WHERE id=s.id;
  END IF;
  INSERT INTO public.turtle_soup_sessions(room_code,created_by,mode,host_slot,current_turn_slot,puzzle_source,
    puzzle_id,soup_type,puzzle_snapshot)
    VALUES (room,p_uid,kind,host,CASE WHEN kind='coop_ai' THEN slot END,src,pid,typ,
      jsonb_build_object('title',p_snapshot->>'title','surface',p_snapshot->>'surface',
        'point_count',jsonb_array_length(p_snapshot->'key_points')))
    RETURNING * INTO s;
  INSERT INTO public.turtle_private_sessions(session_id,snapshot) VALUES(s.id,p_snapshot);
  RETURN to_jsonb(s);
END;
$$;
CREATE OR REPLACE FUNCTION public.turtle_start(p_options jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  s jsonb;
BEGIN
  IF (p_options->>'puzzleSource') NOT IN ('builtin','custom') THEN RAISE EXCEPTION '未知题目来源'; END IF;
  s := public.turtle_ai_start(auth.uid(),p_options,NULL);
  RETURN public.turtle_current(p_options->>'roomCode',(s->>'id')::uuid);
END;
$$;

-- 先占用一个有限时长的裁判席。整个模型请求期间不保持数据库连接。
CREATE OR REPLACE FUNCTION public.turtle_ai_context(p_uid uuid,p_session_id uuid,p_request_id uuid,p_action text,p_content text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  s public.turtle_soup_sessions%ROWTYPE;
  slot text;
  solution jsonb;
  history jsonb;
BEGIN
  SELECT * INTO s FROM public.turtle_soup_sessions WHERE id=p_session_id AND archived_at IS NULL FOR UPDATE;
  SELECT CASE WHEN r.host_account_id=p_uid THEN 'host' WHEN r.guest_account_id=p_uid THEN 'guest' END
    INTO slot FROM public.couple_rooms r WHERE r.code=s.room_code;
  IF slot IS NULL OR s.mode='human_host' OR (s.mode='solo_ai' AND s.created_by IS DISTINCT FROM p_uid)
     OR p_request_id IS NULL THEN RAISE EXCEPTION '无权操作'; END IF;
  IF EXISTS (SELECT 1 FROM public.turtle_soup_messages WHERE id=p_request_id AND session_id=s.id) THEN
    RETURN jsonb_build_object('completed',true);
  END IF;
  IF s.status<>'playing' OR s.ai_busy_until>now() OR p_action NOT IN ('question','hint','guess')
    OR (p_action='hint' AND s.hint_count>=3)
    OR (p_action<>'hint' AND (length(trim(coalesce(p_content,''))) NOT BETWEEN 1 AND 2000
         OR (s.mode='coop_ai' AND s.current_turn_slot IS DISTINCT FROM slot))) THEN
    RAISE EXCEPTION '回合、提示或裁判状态已变化';
  END IF;
  UPDATE public.turtle_private_sessions SET request_id=p_request_id, actor=p_uid, action=p_action, content=p_content
    WHERE session_id=s.id RETURNING snapshot INTO solution;
  IF NOT FOUND THEN RAISE EXCEPTION '题目不可用'; END IF;
  UPDATE public.turtle_soup_sessions SET ai_busy_until=now()+interval '75 seconds',updated_at=now() WHERE id=s.id;
  SELECT coalesce(jsonb_agg(to_jsonb(q) ORDER BY q.created_at),'[]'::jsonb) INTO history FROM (
    SELECT msg_type,left(content,2000) AS content,verdict,created_at
    FROM public.turtle_soup_messages WHERE session_id=s.id AND msg_type IN ('question','guess_bottom','hint')
    ORDER BY created_at DESC LIMIT 30
  ) q;
  RETURN jsonb_build_object('snapshot',solution,'soupType',s.soup_type,
    'matchedPointIds',s.matched_point_ids,'history',history);
END;
$$;

CREATE OR REPLACE FUNCTION public.turtle_ai_finish(p_uid uuid,p_session_id uuid,p_request_id uuid,p_result jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  s public.turtle_soup_sessions%ROWTYPE;
  job public.turtle_private_sessions%ROWTYPE;
  slot text;
  nick text;
  success boolean;
BEGIN
  SELECT * INTO s FROM public.turtle_soup_sessions WHERE id=p_session_id FOR UPDATE;
  SELECT * INTO job FROM public.turtle_private_sessions WHERE session_id=s.id AND actor=p_uid AND request_id=p_request_id;
  IF NOT FOUND THEN RAISE EXCEPTION '裁判任务已过期'; END IF;
  UPDATE public.turtle_private_sessions SET actor=NULL,request_id=NULL,action=NULL,content=NULL WHERE session_id=s.id;
  IF p_result IS NULL THEN
    UPDATE public.turtle_soup_sessions SET ai_busy_until=NULL,updated_at=now() WHERE id=s.id;
    RETURN jsonb_build_object('ok',false);
  END IF;
  SELECT CASE WHEN r.host_account_id=p_uid THEN 'host' WHEN r.guest_account_id=p_uid THEN 'guest' END,
    CASE WHEN r.host_account_id=p_uid THEN r.host_nickname ELSE r.guest_nickname END
    INTO slot,nick FROM public.couple_rooms r WHERE r.code=s.room_code;
  IF slot IS NULL OR s.archived_at IS NOT NULL OR s.status<>'playing' OR s.ai_busy_until IS NULL OR s.ai_busy_until<now()
    THEN RAISE EXCEPTION '对局或裁判任务已失效'; END IF;
  IF job.action='hint' THEN
    INSERT INTO public.turtle_soup_messages(id,room_code,session_id,role,sender_name,msg_type,content)
      VALUES(p_request_id,s.room_code,s.id,'ai','AI 提示','hint',left(p_result->>'hint',60));
    s.hint_count := s.hint_count+1;
  ELSE
    success := job.action='guess' AND (p_result->'passed')='true'::jsonb;
    INSERT INTO public.turtle_soup_messages(id,room_code,session_id,role,sender_slot,sender_name,msg_type,content,verdict)
      VALUES(p_request_id,s.room_code,s.id,'player',slot,coalesce(nick,'玩家'),
       CASE WHEN job.action='question' THEN 'question' ELSE 'guess_bottom' END,job.content,
       CASE WHEN job.action='question' THEN p_result->>'verdict' WHEN success THEN 'SOLVED' ELSE 'NOT_YET' END);
    s.matched_point_ids := p_result->'matched_point_ids';
    IF success THEN
      s.status := 'solved';
      s.ended_at := now();
      s.ai_recap := left(p_result->>'recap',240);
    ELSIF job.action='guess' THEN
      INSERT INTO public.turtle_soup_messages(room_code,session_id,role,sender_name,msg_type,content,created_at)
        VALUES(s.room_code,s.id,'ai','AI 裁判','system',left(p_result->>'missing_nudge',100),clock_timestamp());
    END IF;
    IF s.mode='coop_ai' AND NOT success THEN
      s.current_turn_slot := CASE WHEN slot='host' THEN 'guest' ELSE 'host' END;
    END IF;
  END IF;
  UPDATE public.turtle_soup_sessions SET status=s.status, ended_at=s.ended_at, ai_recap=s.ai_recap,
      ai_busy_until=NULL,updated_at=now(),hint_count=s.hint_count,matched_point_ids=s.matched_point_ids,
      current_turn_slot=s.current_turn_slot WHERE id=s.id;
  RETURN jsonb_build_object('ok',true);
END;
$$;

-- 手动操作均在本局行锁内合并。传目标值而非逐次取反，避免重复点击取消自己的选择。
CREATE OR REPLACE FUNCTION public.turtle_action(p_session_id uuid,p_action text,p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  s public.turtle_soup_sessions%ROWTYPE;
  slot text;
  nick text;
  mid uuid := (p_data->>'id')::uuid;
  body text := trim(coalesce(p_data->>'content',''));
  enable boolean := (p_data->'enabled')='true'::jsonb;
  points jsonb;
BEGIN
  SELECT * INTO s FROM public.turtle_soup_sessions WHERE id=p_session_id AND archived_at IS NULL FOR UPDATE;
  slot := public.get_sync_room_slot(s.room_code);
  IF slot IS NULL OR (s.mode='solo_ai' AND s.created_by IS DISTINCT FROM auth.uid()) THEN RAISE EXCEPTION '对局不可用'; END IF;
  SELECT coalesce(CASE WHEN slot='host' THEN host_nickname ELSE guest_nickname END,'玩家') INTO nick
    FROM public.couple_rooms WHERE code=s.room_code;
  IF p_action='pin' THEN
    IF NOT EXISTS(SELECT 1 FROM public.turtle_soup_messages WHERE id=mid AND session_id=s.id)
      THEN RAISE EXCEPTION '消息不存在'; END IF;
    s.pinned_message_ids := s.pinned_message_ids - mid::text;
    IF enable THEN s.pinned_message_ids := s.pinned_message_ids || to_jsonb(mid::text); END IF;
  ELSIF s.status<>'playing' OR s.ai_busy_until>now() THEN RAISE EXCEPTION '本局已结束或裁判还在处理';
  ELSIF p_action='skip' AND s.mode='coop_ai' AND s.current_turn_slot=slot THEN
    s.current_turn_slot:=CASE WHEN slot='host' THEN 'guest' ELSE 'host' END;
    INSERT INTO public.turtle_soup_messages(room_code,session_id,role,sender_slot,sender_name,msg_type,content)
      VALUES(s.room_code,s.id,'system',slot,'系统','skip_turn',nick||' 跳过了本轮');
  ELSIF p_action='reveal' AND s.mode IN ('coop_ai','solo_ai') THEN
    s.reveal_votes := s.reveal_votes - slot;
    IF enable THEN s.reveal_votes := s.reveal_votes || to_jsonb(slot); END IF;
    IF (s.mode='solo_ai' AND enable) OR (s.reveal_votes ? 'host' AND s.reveal_votes ? 'guest') THEN
      s.status:='revealed'; s.ended_at:=now();
    END IF;
  ELSIF s.mode='human_host' AND slot<>s.host_slot AND p_action IN ('question','guess_bottom') THEN
    IF length(body) NOT BETWEEN 1 AND 2000 THEN RAISE EXCEPTION '内容需为 1 至 2000 字'; END IF;
    INSERT INTO public.turtle_soup_messages(id,room_code,session_id,role,sender_slot,sender_name,msg_type,content)
      VALUES(mid,s.room_code,s.id,'player',slot,nick,p_action,body) ON CONFLICT(id) DO NOTHING;
  ELSIF s.mode='human_host' AND slot=s.host_slot THEN
    SELECT snapshot->'key_points' INTO points FROM public.turtle_private_sessions WHERE session_id=s.id;
    IF p_action='judge' AND p_data->>'verdict' IN ('YES','NO','IRRELEVANT','PARTIAL') THEN
      UPDATE public.turtle_soup_messages SET verdict=p_data->>'verdict'
        WHERE id=mid AND session_id=s.id AND role='player' AND verdict IS NULL;
      IF NOT FOUND THEN RAISE EXCEPTION '该问题已判定或不在本局'; END IF;
      IF body<>'' THEN
        INSERT INTO public.turtle_soup_messages(room_code,session_id,role,sender_slot,sender_name,msg_type,content)
          VALUES(s.room_code,s.id,'host',slot,left(nick||'（主持）',64),'hint',left(body,2000));
      END IF;
    ELSIF p_action='point' THEN
      IF NOT EXISTS (SELECT FROM jsonb_array_elements(points) pt WHERE pt->'id'=p_data->'point')
         THEN RAISE EXCEPTION '真相点不存在'; END IF;
      SELECT coalesce(jsonb_agg(v),'[]'::jsonb) INTO s.matched_point_ids
        FROM jsonb_array_elements(s.matched_point_ids) v WHERE v<>p_data->'point';
      IF enable THEN s.matched_point_ids:=s.matched_point_ids || (p_data->'point'); END IF;
    ELSIF p_action IN ('solved','revealed') THEN
      s.status:=p_action; s.ended_at:=now();
      IF p_action='solved' THEN SELECT jsonb_agg(pt->'id') INTO s.matched_point_ids FROM jsonb_array_elements(points) pt; END IF;
    ELSE RAISE EXCEPTION '当前无法操作'; END IF;
  ELSE RAISE EXCEPTION '请检查当前角色和回合'; END IF;
  UPDATE public.turtle_soup_sessions SET updated_at=now(),status=s.status,ended_at=s.ended_at,
    pinned_message_ids=s.pinned_message_ids, reveal_votes=s.reveal_votes, current_turn_slot=s.current_turn_slot,
    matched_point_ids=s.matched_point_ids WHERE id=s.id;
  RETURN public.turtle_current(s.room_code,s.id);
END;
$$;

REVOKE ALL ON FUNCTION public.turtle_ai_start(uuid,jsonb,jsonb),public.turtle_ai_context(uuid,uuid,uuid,text,text),
  public.turtle_ai_finish(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.turtle_ai_start(uuid,jsonb,jsonb),public.turtle_ai_context(uuid,uuid,uuid,text,text),
  public.turtle_ai_finish(uuid,uuid,uuid,jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.turtle_current(text,uuid),public.turtle_start(jsonb),
  public.turtle_puzzle_catalog(text),public.turtle_action(uuid,text,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.turtle_current(text,uuid),public.turtle_start(jsonb),
  public.turtle_puzzle_catalog(text),public.turtle_action(uuid,text,jsonb) TO authenticated;

-- 默契同频。保留历史轮次，只让同一房间的最新进行局接受作答。
ALTER TABLE public.sync_match_sessions
  ADD COLUMN IF NOT EXISTS source_mode text NOT NULL DEFAULT 'mixed' CHECK(source_mode IN ('mixed','custom_only')),
  ADD COLUMN IF NOT EXISTS ai_queue jsonb NOT NULL DEFAULT '[]'::jsonb;
WITH ranked AS (
  SELECT id,row_number() OVER (PARTITION BY room_code ORDER BY updated_at DESC,id DESC) AS rn
  FROM public.sync_match_sessions WHERE status='playing'
)
UPDATE public.sync_match_sessions s SET status='finished',ended_at=now()
  FROM ranked r WHERE s.id=r.id AND r.rn>1;
CREATE UNIQUE INDEX IF NOT EXISTS uq_sync_active_room ON public.sync_match_sessions(room_code) WHERE status='playing';
REVOKE INSERT,UPDATE,DELETE ON public.sync_match_sessions,public.sync_match_rounds,
  public.sync_match_played_history FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.guard_sync_active()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  sid uuid;
  kind text;
  val text;
BEGIN
  IF TG_TABLE_NAME='sync_match_answers' THEN
    SELECT session_id,prompt_type INTO sid,kind FROM public.sync_match_rounds WHERE id=NEW.round_id;
    val:=coalesce(NEW.answer_payload->>'value','');
    IF (kind='word' AND (length(val)>24 OR public.normalize_sync_word(val)=''))
       OR (kind='binary' AND val NOT IN ('0','1'))
       OR (kind='four_choice' AND val NOT IN ('0','1','2','3'))
       OR (kind='slider' AND val !~ '^(100|[1-9]?[0-9])$')
       THEN RAISE EXCEPTION '答案无效，请重新填写'; END IF;
  ELSE sid:=NEW.session_id; END IF;
  PERFORM 1 FROM public.sync_match_sessions WHERE id=sid AND status='playing' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '本局已结束'; END IF;
  -- 首个答案原先只写私表。更新公开版本通知对方重新读取已锁定标志。
  IF TG_TABLE_NAME='sync_match_answers' THEN
    UPDATE public.sync_match_sessions SET updated_at=clock_timestamp() WHERE id=sid;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS sync_guard_answer ON public.sync_match_answers;
CREATE TRIGGER sync_guard_answer BEFORE INSERT ON public.sync_match_answers
  FOR EACH ROW EXECUTE FUNCTION public.guard_sync_active();
DROP TRIGGER IF EXISTS sync_guard_round ON public.sync_match_rounds;
CREATE TRIGGER sync_guard_round BEFORE UPDATE ON public.sync_match_rounds
  FOR EACH ROW EXECUTE FUNCTION public.guard_sync_active();

CREATE OR REPLACE FUNCTION public.sync_ready(p_round_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  r public.sync_match_rounds%ROWTYPE;
  slot text;
BEGIN
  SELECT * INTO r FROM public.sync_match_rounds WHERE id=p_round_id FOR UPDATE;
  slot:=public.get_sync_room_slot(r.room_code);
  IF slot IS NULL OR r.revealed_at IS NULL THEN RAISE EXCEPTION '无法推进该回合'; END IF;
  IF NOT (r.next_ready_slots ? slot) THEN
    UPDATE public.sync_match_rounds SET next_ready_slots=next_ready_slots || to_jsonb(slot)
      WHERE id=r.id RETURNING * INTO r;
  END IF;
  RETURN r.next_ready_slots;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_game_update(p_room_code text,p_session_id uuid,p_action text,p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE
  s public.sync_match_sessions%ROWTYPE;
  r public.sync_match_rounds%ROWTYPE;
  slot text:=public.get_sync_room_slot(p_room_code);
  q jsonb;
  candidate jsonb;
  pos int;
  src text;
  key_name text;
  total int;
  matched int;
BEGIN
  IF slot IS NULL THEN RAISE EXCEPTION '无权访问该房间'; END IF;
  IF p_action='start' THEN
    PERFORM 1 FROM public.couple_rooms WHERE code=p_room_code FOR UPDATE;
    SELECT * INTO s FROM public.sync_match_sessions WHERE room_code=p_room_code AND status='playing' FOR UPDATE;
    IF FOUND THEN
      IF s.id IS DISTINCT FROM (p_data->>'previous')::uuid THEN RAISE EXCEPTION '对方已经开局，请刷新后继续'; END IF;
      UPDATE public.sync_match_sessions SET status='finished',ended_at=now(),updated_at=now() WHERE id=s.id;
    END IF;
    INSERT INTO public.sync_match_sessions(id,room_code,categories,prompt_types,created_by,source_mode,ai_queue)
      VALUES(p_session_id,p_room_code,p_data->'categories',p_data->'prompt_types',auth.uid(),p_data->>'source_mode',
        coalesce(p_data->'ai_queue','[]'::jsonb))
      RETURNING * INTO s;
    RETURN to_jsonb(s);
  END IF;
  SELECT * INTO s FROM public.sync_match_sessions
    WHERE room_code=p_room_code AND id=p_session_id AND status='playing' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '本局已结束'; END IF;
  IF p_action='finish' THEN
    SELECT count(*),count(*) FILTER(WHERE is_matched) INTO total,matched
      FROM public.sync_match_rounds WHERE session_id=s.id AND revealed_at IS NOT NULL;
    IF total=0 OR total IS DISTINCT FROM (p_data->>'total_answered')::int OR matched IS DISTINCT FROM (p_data->>'matched_count')::int
      THEN RAISE EXCEPTION '成绩已变化，请刷新后重新结算'; END IF;
    UPDATE public.sync_match_sessions SET status='finished',total_answered=total,matched_count=matched,
      match_rate=round(100.0*matched/total,1),report_snapshot=p_data,updated_at=now(),ended_at=now(),ai_queue='[]'
      WHERE id=s.id RETURNING * INTO s;
    RETURN to_jsonb(s);
  ELSIF p_action='queue' THEN
    q:=s.ai_queue || p_data;
    IF jsonb_typeof(p_data)<>'array' OR jsonb_array_length(q)>60 THEN RAISE EXCEPTION '待答题库最多 60 题'; END IF;
    UPDATE public.sync_match_sessions SET ai_queue=q,updated_at=now() WHERE id=s.id;
    RETURN q;
  ELSIF p_action='append' THEN
    pos:=(p_data->>'index')::int;
    SELECT * INTO r FROM public.sync_match_rounds WHERE session_id=s.id AND round_index=pos;
    IF FOUND THEN RETURN to_jsonb(r); END IF;
    IF pos<>(SELECT coalesce(max(round_index),-1)+1 FROM public.sync_match_rounds WHERE session_id=s.id)
      THEN RAISE EXCEPTION '回合已变化，请刷新'; END IF;
    candidate:=coalesce(s.ai_queue->0,p_data->'candidate');
    src:=candidate->>'prompt_source';
    key_name:=candidate->>'prompt_key';
    IF src='builtin' AND s.source_mode='custom_only' THEN RAISE EXCEPTION '本局只能用自定义题目'; END IF;
    IF NOT (s.categories ? (candidate->>'category')) OR NOT (s.prompt_types ? (candidate->>'prompt_type'))
      THEN RAISE EXCEPTION '题目不符合当前分类'; END IF;
    INSERT INTO public.sync_match_rounds(session_id,room_code,round_index,prompt_source,prompt_id,category,
      prompt_type,prompt_payload,created_by_slot)
      VALUES(s.id,p_room_code,pos,src,candidate->>'prompt_id',candidate->>'category',
      candidate->>'prompt_type',candidate->'prompt_payload',slot) RETURNING * INTO r;
    IF src<>'ai' THEN
      DELETE FROM public.sync_match_played_history WHERE room_code=p_room_code AND (p_data->'reset_keys') ? prompt_key;
      INSERT INTO public.sync_match_played_history(room_code,prompt_key) VALUES(p_room_code,key_name)
        ON CONFLICT(room_code,prompt_key) DO NOTHING;
    END IF;
    UPDATE public.sync_match_sessions SET updated_at=now(),ai_queue=CASE WHEN src='ai' THEN ai_queue-0 ELSE ai_queue END
      WHERE id=s.id;
    RETURN to_jsonb(r);
  END IF;
  RAISE EXCEPTION '未知操作';
END;
$$;
REVOKE ALL ON FUNCTION public.guard_sync_active(), public.sync_ready(uuid),
 public.sync_game_update(text,uuid,text,jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.sync_ready(uuid),public.sync_game_update(text,uuid,text,jsonb) TO authenticated;

COMMIT;
