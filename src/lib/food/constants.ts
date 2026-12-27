import type { FoodCategory, ShopStatus } from './types';

export const FOOD_CATEGORIES: FoodCategory[] = [
  '正餐',
  '小吃',
  '主食面点',
  '烧烤火锅',
  '甜品饮品',
  '特产伴手礼',
  '其他',
];

export const CATEGORY_META: Record<
  FoodCategory | 'default',
  { label: string; bg: string; text: string; border: string; iconKey: string }
> = {
  正餐: { label: '正餐', bg: 'bg-[#EEF3FD]', text: 'text-[#3D465C]', border: 'border-[#CAD4EE]', iconKey: 'utensils' },
  小吃: { label: '小吃', bg: 'bg-amber-50', text: 'text-amber-700', border: 'border-amber-200', iconKey: 'cookie' },
  主食面点: { label: '主食面点', bg: 'bg-orange-50', text: 'text-orange-700', border: 'border-orange-200', iconKey: 'wheat' },
  烧烤火锅: { label: '烧烤火锅', bg: 'bg-rose-50', text: 'text-rose-700', border: 'border-rose-200', iconKey: 'flame' },
  甜品饮品: { label: '甜品饮品', bg: 'bg-pink-50', text: 'text-pink-700', border: 'border-pink-200', iconKey: 'coffee' },
  特产伴手礼: { label: '特产伴手礼', bg: 'bg-indigo-50', text: 'text-indigo-700', border: 'border-indigo-200', iconKey: 'gift' },
  其他: { label: '其他', bg: 'bg-slate-100', text: 'text-slate-600', border: 'border-slate-200', iconKey: 'soup' },
  default: { label: '美食', bg: 'bg-[#EEF3FD]', text: 'text-[#545E79]', border: 'border-[#CAD4EE]', iconKey: 'utensils' },
};

export const SHOP_STATUS_LIST: ShopStatus[] = ['want', 'eaten', 'avoid'];

export const SHOP_STATUS_META: Record<
  ShopStatus,
  { label: string; shortLabel: string; bg: string; text: string; border: string; dot: string }
> = {
  want: {
    label: '想吃',
    shortLabel: '想吃',
    bg: 'bg-[#EEF3FD]',
    text: 'text-[#3D465C]',
    border: 'border-[#BDC6E3]',
    dot: 'bg-[#545E79]',
  },
  eaten: {
    label: '已吃过',
    shortLabel: '已吃',
    bg: 'bg-emerald-50',
    text: 'text-emerald-700',
    border: 'border-emerald-200',
    dot: 'bg-emerald-500',
  },
  avoid: {
    label: '避雷',
    shortLabel: '避雷',
    bg: 'bg-rose-50',
    text: 'text-rose-700',
    border: 'border-rose-200',
    dot: 'bg-rose-500',
  },
};

export interface ChinaProvinceMeta {
  adcode: string;
  name: string;
  shortName: string;
  center: [number, number];
}

export const CHINA_PROVINCES: ChinaProvinceMeta[] = [
  { adcode: '110000', name: '北京市', shortName: '北京', center: [116.405, 39.905] },
  { adcode: '120000', name: '天津市', shortName: '天津', center: [117.190, 39.126] },
  { adcode: '130000', name: '河北省', shortName: '河北', center: [114.502, 38.045] },
  { adcode: '140000', name: '山西省', shortName: '山西', center: [112.549, 37.857] },
  { adcode: '150000', name: '内蒙古自治区', shortName: '内蒙古', center: [111.671, 40.818] },
  { adcode: '210000', name: '辽宁省', shortName: '辽宁', center: [123.429, 41.797] },
  { adcode: '220000', name: '吉林省', shortName: '吉林', center: [125.325, 43.887] },
  { adcode: '230000', name: '黑龙江省', shortName: '黑龙江', center: [126.642, 45.757] },
  { adcode: '310000', name: '上海市', shortName: '上海', center: [121.473, 31.232] },
  { adcode: '320000', name: '江苏省', shortName: '江苏', center: [118.767, 32.042] },
  { adcode: '330000', name: '浙江省', shortName: '浙江', center: [120.154, 30.287] },
  { adcode: '340000', name: '安徽省', shortName: '安徽', center: [117.283, 31.861] },
  { adcode: '350000', name: '福建省', shortName: '福建', center: [119.306, 26.075] },
  { adcode: '360000', name: '江西省', shortName: '江西', center: [115.892, 28.676] },
  { adcode: '370000', name: '山东省', shortName: '山东', center: [117.001, 36.676] },
  { adcode: '410000', name: '河南省', shortName: '河南', center: [113.665, 34.758] },
  { adcode: '420000', name: '湖北省', shortName: '湖北', center: [114.299, 30.584] },
  { adcode: '430000', name: '湖南省', shortName: '湖南', center: [112.982, 28.194] },
  { adcode: '440000', name: '广东省', shortName: '广东', center: [113.281, 23.125] },
  { adcode: '450000', name: '广西壮族自治区', shortName: '广西', center: [108.320, 22.824] },
  { adcode: '460000', name: '海南省', shortName: '海南', center: [110.331, 20.032] },
  { adcode: '500000', name: '重庆市', shortName: '重庆', center: [106.505, 29.533] },
  { adcode: '510000', name: '四川省', shortName: '四川', center: [104.066, 30.659] },
  { adcode: '520000', name: '贵州省', shortName: '贵州', center: [106.713, 26.578] },
  { adcode: '530000', name: '云南省', shortName: '云南', center: [102.712, 25.041] },
  { adcode: '540000', name: '西藏自治区', shortName: '西藏', center: [91.132, 29.660] },
  { adcode: '610000', name: '陕西省', shortName: '陕西', center: [108.948, 34.263] },
  { adcode: '620000', name: '甘肃省', shortName: '甘肃', center: [103.824, 36.058] },
  { adcode: '630000', name: '青海省', shortName: '青海', center: [101.778, 36.623] },
  { adcode: '640000', name: '宁夏回族自治区', shortName: '宁夏', center: [106.278, 38.466] },
  { adcode: '650000', name: '新疆维吾尔自治区', shortName: '新疆', center: [87.618, 43.793] },
  { adcode: '710000', name: '台湾省', shortName: '台湾', center: [120.961, 23.698] },
  { adcode: '810000', name: '香港特别行政区', shortName: '香港', center: [114.173, 22.320] },
  { adcode: '820000', name: '澳门特别行政区', shortName: '澳门', center: [113.544, 22.199] },
];

export const CHINA_PROVINCE_MAP = new Map(CHINA_PROVINCES.map((p) => [p.adcode, p]));

// 与 world-atlas/countries-110m.json 中中国及港澳台重叠的 ISO 3166-1 数字代码
export const WORLD_CHINA_EXCLUDED_IDS = new Set(['156', '158', '344', '446']);

export interface DefaultOverseasRegionSeed {
  name: string;
  country_codes: string[];
  sort_order: number;
  labelCenter: [number, number];
}

// 7 个默认海外大区（ISO 3166-1 数字代码，与 world-atlas countries-110m.json 的 feature.id 对齐）
export const DEFAULT_OVERSEAS_REGIONS: DefaultOverseasRegionSeed[] = [
  {
    name: '日韩',
    country_codes: ['392', '410', '408'],
    sort_order: 1,
    labelCenter: [134, 36],
  },
  {
    name: '东南亚',
    country_codes: ['764', '704', '458', '360', '608', '116', '418', '104', '096', '626'],
    sort_order: 2,
    labelCenter: [106, 12],
  },
  {
    name: '欧洲',
    country_codes: [
      '250', '276', '380', '724', '620', '826', '372', '528', '056', '442',
      '756', '040', '208', '578', '752', '246', '352', '616', '203', '703',
      '348', '642', '100', '300', '191', '705', '070', '688', '499', '807',
      '008', '440', '428', '233', '112', '804', '498', '196',
    ],
    sort_order: 3,
    labelCenter: [14, 50],
  },
  {
    name: '北美',
    country_codes: ['840', '124', '304'],
    sort_order: 4,
    labelCenter: [-100, 44],
  },
  {
    name: '拉美',
    country_codes: [
      '484', '076', '032', '152', '604', '170', '862', '218', '068', '600',
      '858', '328', '740', '591', '188', '558', '340', '222', '320', '084',
      '192', '388', '332', '214', '630', '044', '780', '238',
    ],
    sort_order: 5,
    labelCenter: [-62, -14],
  },
  {
    name: '大洋洲',
    country_codes: ['036', '554', '598', '242', '090', '548', '540'],
    sort_order: 6,
    labelCenter: [138, -25],
  },
  {
    name: '中东非洲',
    country_codes: [
      '792', '784', '634', '414', '682', '512', '887', '400', '376', '422',
      '275', '760', '368', '364', '818', '504', '012', '788', '434', '732',
      '710', '404', '834', '231', '566', '288', '686', '384', '120', '024',
      '508', '450', '516', '072', '716', '894', '454', '800', '646', '108',
      '729', '728', '148', '562', '466', '478', '854', '324', '624', '694',
      '430', '768', '204', '140', '178', '180', '266', '226', '232', '262',
      '706', '426', '748', '270',
    ],
    sort_order: 7,
    labelCenter: [25, 8],
  },
];

// world-atlas countries-110m.json 全量国家中文名索引（剔除中国/港澳台及南极无人区）
export const WORLD_COUNTRY_OPTIONS: Array<{ code: string; name: string; enName: string }> = [
  // 日韩
  { code: '392', name: '日本', enName: 'Japan' },
  { code: '410', name: '韩国', enName: 'South Korea' },
  { code: '408', name: '朝鲜', enName: 'North Korea' },
  // 东南亚
  { code: '764', name: '泰国', enName: 'Thailand' },
  { code: '704', name: '越南', enName: 'Vietnam' },
  { code: '458', name: '马来西亚', enName: 'Malaysia' },
  { code: '360', name: '印度尼西亚', enName: 'Indonesia' },
  { code: '608', name: '菲律宾', enName: 'Philippines' },
  { code: '116', name: '柬埔寨', enName: 'Cambodia' },
  { code: '418', name: '老挝', enName: 'Laos' },
  { code: '104', name: '缅甸', enName: 'Myanmar' },
  { code: '096', name: '文莱', enName: 'Brunei' },
  { code: '626', name: '东帝汶', enName: 'Timor-Leste' },
  // 南亚/中亚/其他亚洲
  { code: '356', name: '印度', enName: 'India' },
  { code: '144', name: '斯里兰卡', enName: 'Sri Lanka' },
  { code: '524', name: '尼泊尔', enName: 'Nepal' },
  { code: '064', name: '不丹', enName: 'Bhutan' },
  { code: '050', name: '孟加拉国', enName: 'Bangladesh' },
  { code: '586', name: '巴基斯坦', enName: 'Pakistan' },
  { code: '004', name: '阿富汗', enName: 'Afghanistan' },
  { code: '496', name: '蒙古', enName: 'Mongolia' },
  { code: '398', name: '哈萨克斯坦', enName: 'Kazakhstan' },
  { code: '860', name: '乌兹别克斯坦', enName: 'Uzbekistan' },
  { code: '417', name: '吉尔吉斯斯坦', enName: 'Kyrgyzstan' },
  { code: '762', name: '塔吉克斯坦', enName: 'Tajikistan' },
  { code: '795', name: '土库曼斯坦', enName: 'Turkmenistan' },
  { code: '643', name: '俄罗斯', enName: 'Russia' },
  { code: '268', name: '格鲁吉亚', enName: 'Georgia' },
  { code: '051', name: '亚美尼亚', enName: 'Armenia' },
  { code: '031', name: '阿塞拜疆', enName: 'Azerbaijan' },
  // 欧洲
  { code: '250', name: '法国', enName: 'France' },
  { code: '276', name: '德国', enName: 'Germany' },
  { code: '380', name: '意大利', enName: 'Italy' },
  { code: '724', name: '西班牙', enName: 'Spain' },
  { code: '620', name: '葡萄牙', enName: 'Portugal' },
  { code: '826', name: '英国', enName: 'United Kingdom' },
  { code: '372', name: '爱尔兰', enName: 'Ireland' },
  { code: '528', name: '荷兰', enName: 'Netherlands' },
  { code: '056', name: '比利时', enName: 'Belgium' },
  { code: '442', name: '卢森堡', enName: 'Luxembourg' },
  { code: '756', name: '瑞士', enName: 'Switzerland' },
  { code: '040', name: '奥地利', enName: 'Austria' },
  { code: '208', name: '丹麦', enName: 'Denmark' },
  { code: '578', name: '挪威', enName: 'Norway' },
  { code: '752', name: '瑞典', enName: 'Sweden' },
  { code: '246', name: '芬兰', enName: 'Finland' },
  { code: '352', name: '冰岛', enName: 'Iceland' },
  { code: '616', name: '波兰', enName: 'Poland' },
  { code: '203', name: '捷克', enName: 'Czechia' },
  { code: '703', name: '斯洛伐克', enName: 'Slovakia' },
  { code: '348', name: '匈牙利', enName: 'Hungary' },
  { code: '642', name: '罗马尼亚', enName: 'Romania' },
  { code: '100', name: '保加利亚', enName: 'Bulgaria' },
  { code: '300', name: '希腊', enName: 'Greece' },
  { code: '191', name: '克罗地亚', enName: 'Croatia' },
  { code: '705', name: '斯洛文尼亚', enName: 'Slovenia' },
  { code: '070', name: '波黑', enName: 'Bosnia and Herz.' },
  { code: '688', name: '塞尔维亚', enName: 'Serbia' },
  { code: '499', name: '黑山', enName: 'Montenegro' },
  { code: '807', name: '北马其顿', enName: 'Macedonia' },
  { code: '008', name: '阿尔巴尼亚', enName: 'Albania' },
  { code: '440', name: '立陶宛', enName: 'Lithuania' },
  { code: '428', name: '拉脱维亚', enName: 'Latvia' },
  { code: '233', name: '爱沙尼亚', enName: 'Estonia' },
  { code: '112', name: '白俄罗斯', enName: 'Belarus' },
  { code: '804', name: '乌克兰', enName: 'Ukraine' },
  { code: '498', name: '摩尔多瓦', enName: 'Moldova' },
  { code: '196', name: '塞浦路斯', enName: 'Cyprus' },
  // 北美
  { code: '840', name: '美国', enName: 'United States' },
  { code: '124', name: '加拿大', enName: 'Canada' },
  { code: '304', name: '格陵兰', enName: 'Greenland' },
  // 拉美
  { code: '484', name: '墨西哥', enName: 'Mexico' },
  { code: '076', name: '巴西', enName: 'Brazil' },
  { code: '032', name: '阿根廷', enName: 'Argentina' },
  { code: '152', name: '智利', enName: 'Chile' },
  { code: '604', name: '秘鲁', enName: 'Peru' },
  { code: '170', name: '哥伦比亚', enName: 'Colombia' },
  { code: '862', name: '委内瑞拉', enName: 'Venezuela' },
  { code: '218', name: '厄瓜多尔', enName: 'Ecuador' },
  { code: '068', name: '玻利维亚', enName: 'Bolivia' },
  { code: '600', name: '巴拉圭', enName: 'Paraguay' },
  { code: '858', name: '乌拉圭', enName: 'Uruguay' },
  { code: '328', name: '圭亚那', enName: 'Guyana' },
  { code: '740', name: '苏里南', enName: 'Suriname' },
  { code: '591', name: '巴拿马', enName: 'Panama' },
  { code: '188', name: '哥斯达黎加', enName: 'Costa Rica' },
  { code: '558', name: '尼加拉瓜', enName: 'Nicaragua' },
  { code: '340', name: '洪都拉斯', enName: 'Honduras' },
  { code: '222', name: '萨尔瓦多', enName: 'El Salvador' },
  { code: '320', name: '危地马拉', enName: 'Guatemala' },
  { code: '084', name: '伯利兹', enName: 'Belize' },
  { code: '192', name: '古巴', enName: 'Cuba' },
  { code: '388', name: '牙买加', enName: 'Jamaica' },
  { code: '332', name: '海地', enName: 'Haiti' },
  { code: '214', name: '多米尼加', enName: 'Dominican Rep.' },
  { code: '630', name: '波多黎各', enName: 'Puerto Rico' },
  { code: '044', name: '巴哈马', enName: 'Bahamas' },
  { code: '780', name: '特立尼达和多巴哥', enName: 'Trinidad and Tobago' },
  { code: '238', name: '福克兰群岛', enName: 'Falkland Is.' },
  // 大洋洲
  { code: '036', name: '澳大利亚', enName: 'Australia' },
  { code: '554', name: '新西兰', enName: 'New Zealand' },
  { code: '598', name: '巴布亚新几内亚', enName: 'Papua New Guinea' },
  { code: '242', name: '斐济', enName: 'Fiji' },
  { code: '090', name: '所罗门群岛', enName: 'Solomon Is.' },
  { code: '548', name: '瓦努阿图', enName: 'Vanuatu' },
  { code: '540', name: '新喀里多尼亚', enName: 'New Caledonia' },
  // 中东非洲
  { code: '792', name: '土耳其', enName: 'Turkey' },
  { code: '784', name: '阿联酋', enName: 'United Arab Emirates' },
  { code: '634', name: '卡塔尔', enName: 'Qatar' },
  { code: '414', name: '科威特', enName: 'Kuwait' },
  { code: '682', name: '沙特阿拉伯', enName: 'Saudi Arabia' },
  { code: '512', name: '阿曼', enName: 'Oman' },
  { code: '887', name: '也门', enName: 'Yemen' },
  { code: '400', name: '约旦', enName: 'Jordan' },
  { code: '376', name: '以色列', enName: 'Israel' },
  { code: '422', name: '黎巴嫩', enName: 'Lebanon' },
  { code: '275', name: '巴勒斯坦', enName: 'Palestine' },
  { code: '760', name: '叙利亚', enName: 'Syria' },
  { code: '368', name: '伊拉克', enName: 'Iraq' },
  { code: '364', name: '伊朗', enName: 'Iran' },
  { code: '818', name: '埃及', enName: 'Egypt' },
  { code: '504', name: '摩洛哥', enName: 'Morocco' },
  { code: '012', name: '阿尔及利亚', enName: 'Algeria' },
  { code: '788', name: '突尼斯', enName: 'Tunisia' },
  { code: '434', name: '利比亚', enName: 'Libya' },
  { code: '732', name: '西撒哈拉', enName: 'W. Sahara' },
  { code: '710', name: '南非', enName: 'South Africa' },
  { code: '404', name: '肯尼亚', enName: 'Kenya' },
  { code: '834', name: '坦桑尼亚', enName: 'Tanzania' },
  { code: '231', name: '埃塞俄比亚', enName: 'Ethiopia' },
  { code: '566', name: '尼日利亚', enName: 'Nigeria' },
  { code: '288', name: '加纳', enName: 'Ghana' },
  { code: '686', name: '塞内加尔', enName: 'Senegal' },
  { code: '384', name: '科特迪瓦', enName: "Côte d'Ivoire" },
  { code: '120', name: '喀麦隆', enName: 'Cameroon' },
  { code: '024', name: '安哥拉', enName: 'Angola' },
  { code: '508', name: '莫桑比克', enName: 'Mozambique' },
  { code: '450', name: '马达加斯加', enName: 'Madagascar' },
  { code: '516', name: '纳米比亚', enName: 'Namibia' },
  { code: '072', name: '博茨瓦纳', enName: 'Botswana' },
  { code: '716', name: '津巴布韦', enName: 'Zimbabwe' },
  { code: '894', name: '赞比亚', enName: 'Zambia' },
  { code: '454', name: '马拉维', enName: 'Malawi' },
  { code: '800', name: '乌干达', enName: 'Uganda' },
  { code: '646', name: '卢旺达', enName: 'Rwanda' },
  { code: '108', name: '布隆迪', enName: 'Burundi' },
  { code: '729', name: '苏丹', enName: 'Sudan' },
  { code: '728', name: '南苏丹', enName: 'S. Sudan' },
  { code: '148', name: '乍得', enName: 'Chad' },
  { code: '562', name: '尼日尔', enName: 'Niger' },
  { code: '466', name: '马里', enName: 'Mali' },
  { code: '478', name: '毛里塔尼亚', enName: 'Mauritania' },
  { code: '854', name: '布基纳法索', enName: 'Burkina Faso' },
  { code: '324', name: '几内亚', enName: 'Guinea' },
  { code: '624', name: '几内亚比绍', enName: 'Guinea-Bissau' },
  { code: '694', name: '塞拉利昂', enName: 'Sierra Leone' },
  { code: '430', name: '利比里亚', enName: 'Liberia' },
  { code: '768', name: '多哥', enName: 'Togo' },
  { code: '204', name: '贝宁', enName: 'Benin' },
  { code: '140', name: '中非', enName: 'Central African Rep.' },
  { code: '178', name: '刚果(布)', enName: 'Congo' },
  { code: '180', name: '刚果(金)', enName: 'Dem. Rep. Congo' },
  { code: '266', name: '加蓬', enName: 'Gabon' },
  { code: '226', name: '赤道几内亚', enName: 'Eq. Guinea' },
  { code: '232', name: '厄立特里亚', enName: 'Eritrea' },
  { code: '262', name: '吉布提', enName: 'Djibouti' },
  { code: '706', name: '索马里', enName: 'Somalia' },
  { code: '426', name: '莱索托', enName: 'Lesotho' },
  { code: '748', name: '斯威士兰', enName: 'eSwatini' },
  { code: '270', name: '冈比亚', enName: 'Gambia' },
];

export const WORLD_COUNTRY_NAME_MAP = new Map(WORLD_COUNTRY_OPTIONS.map((c) => [c.code, c.name]));

// DuoSpace 地图主题色 Token（严格跟随 tailwind.config.ts palette）
export const FOOD_MAP_COLORS = {
  ocean: '#EEF3FD',          // 浅冰蓝背景
  landDefault: '#DCE2EC',    // 未记录素灰（柔和但与冰蓝底清晰分层）
  landUnassigned: '#E6EAF2', // 未归类国家浅素灰
  landStroke: '#FFFFFF',     // 边界白线
  lit: '#545E79',            // DuoSpace 主色（palette-700）
  litHover: '#3D465C',       // palette-800
  selectedStroke: '#2C3345', // 选中边界深烟青
  selectedFill: '#3D465C',   // 选中填充
  badgeBg: '#2C3345',        // 圆形数字角标背景
  badgeText: '#FFFFFF',      // 圆形数字角标文字
  nineDashStroke: '#9BA8C8', // 九段线素雅烟蓝
};
