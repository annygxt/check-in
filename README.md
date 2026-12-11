# 一键定位签到系统（PWA 桌面/手机通用 + GitHub Pages 部署）

一套轻量级、免服务器运维的定位签到系统：
- **使用者端 (`index.html`)**：首次填写一次姓名自动记住；此后点开桌面图标即刻自动获取定位，**在规定范围内显示“签到成功”并自动关闭窗口**，**不在范围内则保留页面提示异常**（异常数据不计入后台）。
- **管理员端 (`admin.html`)**：查看所有签到成功明细、一键将当前位置设为规定打卡中心点、按姓名/日期筛选，以及**一键导出标准 `.xlsx` Excel 汇总表**。
- **全平台桌面图标 (`PWA`)**：支持 Windows / Mac 电脑（Chrome / Edge 添加到桌面）及 Android / iPhone 手机（添加到主屏幕）。

---

## 目录结构

```text
D:\check in\
├── index.html          # 使用者一键定位签到页
├── admin.html          # 管理员数据后台与 Excel 导出页
├── manifest.json       # PWA 桌面与手机图标应用清单
├── sw.js               # Service Worker 离线与自动更新脚本
├── supabase_init.sql   # Supabase 云数据库一键建表与安全策略 SQL
├── css/
│   └── style.css       # 自适应界面样式（零外部 CDN 依赖）
├── js/
│   ├── config.js       # 全局配置（在此填入 Supabase URL 和 Key）
│   ├── db.js           # 数据通信与经纬度 Haversine 距离计算模块
│   └── excel.js        # 纯原生标准 .xlsx Excel 生成导出模块
└── icons/              # 桌面与手机应用图标 (192x192 / 512x512 / SVG)
```
