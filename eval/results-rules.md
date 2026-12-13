## Eval results (rules parser, 26 cases)

| Parsing field | Accuracy |
|---|---|
| conditions | 96% |
| age | 92% |
| sex | 96% |
| pregnant | 100% |
| state | 100% |
| country | 96% |
| **all fields** | **97%** |

Retrieval recall (labelled trials returned by search): **96%**

| Matching | Pairs | Accuracy | Precision | Recall |
|---|---|---|---|---|
| Matcher alone (expected profile) | 104 | 100% | 100% | 100% |
| End to end (parsed profile) | 104 | 97% | 95% | 100% |

<details><summary>Parsing misses</summary>

- hard-3: age expected 91, got None
- hard-5: conditions expected ['breast cancer'], got []
- hard-5: age expected 50, got None
- hard-5: sex expected 'female', got None
- hard-5: country expected 'Mexico', got None

</details>
