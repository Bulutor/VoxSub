# VoxSub 首轮盲测

100 条中泰/中日/中韩/英中翻译测试，4 个本地 Ollama 模型。

## 结果入口

- `report/selection.md`：结论、分方向指标、暂定路由、待人工评分事项
- `report/report.md`：自动指标明细
- `report/scores.csv`：每条译文 + chrF-like + 脚本/长度指标
- `profiles/model-profiles.json`：可直接落地的 ModelProfile
- `profiles/model-profiles.md`：人读版配置与提示词
- `blind/rating_th.xlsx`：泰语评审，37 行
- `blind/rating_zh.xlsx`：中文评审，52 行
- `blind/rating_ja_ko.xlsx`：日/韩，11 行，暂无人评审
- `blind/key.json`：模型匿名映射，**评完再看**

## 数据

- A 半 50：TED2020 人工字幕（视频演讲）；因 WMT26 测试包在 Google Drive 不可达，改用 TED2020。
- B 半 50：用户提供的 50 组中泰对照，25 组中→泰、25 组泰→中。
- 方向：zh→th 37、th→zh 37、zh→ja 8、ja→zh 7、zh→ko 3、ko→zh 3、en→zh 5。

## 复现

```powershell
# 语料（需要 raw/ted2020_cn 下的 TED2020 文件）
python build_corpus.py

# 跑 4 个模型
node run_blindtest.mjs

# 自动指标
python score_outputs.py

# 匿名评分表
node build_blind.mjs
python make_rating_xlsx.py
```

## 模型

| id | Ollama 模型 | 角色 |
|---|---|---|
| qwen3.5-4b | `qwen3.5:4b` | 初翻默认 |
| hy-mt-7b | `demonbyron/HY-MT1.5-7B:Q4_K_M` | 中→泰/中→日质量档 |
| gemma3-4b | `gemma3:4b` | 兜底，不推荐默认 |
| translategemma-4b | `translategemma:4b` | 可选英→中 |

## 注意

- `chrf_like` 是字符 n-gram F-score，不是官方 chrF，不能替代人工。
- TED2020 污染风险高；只有 B 半（你的素材）是低污染证据。
- 中→日/中→韩/日→中/韩→中/英→中样本量很小，结论仅作方向性参考。
