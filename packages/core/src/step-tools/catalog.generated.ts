// GENERATED MIRROR of tools.json (runtime must not import JSON without attributes).
// Sync guarded by test/step-tools/step-tools.test.ts.
/** STEP_TOOL_CATALOG_RAW: exported step-tools API. */
export const STEP_TOOL_CATALOG_RAW = {
  "schemaVersion": "step-tools@1",
  "nodes": {
    "structure": [
      "step_overview",
      "step_list_faces",
      "step_get_face",
      "step_list_edges",
      "step_get_edge",
      "step_section",
      "step_band_profiles",
      "step_find_patterns",
      "step_surface_groups",
      "faijs_lookup",
      "submit_structure"
    ],
    "model": [
      "step_overview",
      "step_list_faces",
      "step_get_face",
      "step_list_edges",
      "step_get_edge",
      "step_section",
      "step_band_profiles",
      "step_find_patterns",
      "step_surface_groups",
      "faijs_lookup",
      "commit"
    ]
  },
  "tools": [
    {
      "name": "step_overview",
      "tier": "P0",
      "description": "重读全局/逐实体摘要：单位、实体清单与逐实体指标、bbox/体积/质心、面型/轴/半径词汇、候选轴、数据包能力清单。",
      "parameters": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "solid": {
            "type": "integer",
            "minimum": 0
          }
        }
      }
    },
    {
      "name": "step_list_faces",
      "tier": "P0",
      "description": "紧凑面索引/筛选（按实体、曲面类型、候选轴、bbox），返回 total/truncated 与面摘要行。",
      "parameters": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "solid": {
            "type": "integer",
            "minimum": 0
          },
          "surface_type": {
            "type": "string"
          },
          "axis_id": {
            "type": "string",
            "pattern": "^axis-\\d+$"
          },
          "bbox": {
            "type": "array",
            "minItems": 6,
            "maxItems": 6,
            "items": {
              "type": "number"
            }
          },
          "limit": {
            "type": "integer",
            "minimum": 1,
            "maximum": 40
          },
          "offset": {
            "type": "integer",
            "minimum": 0
          },
          "sort": {
            "enum": [
              "id",
              "area",
              "type"
            ]
          }
        }
      }
    },
    {
      "name": "step_get_face",
      "tier": "P0",
      "description": "单面精确数据：曲面全精度参数、有序环边（边 id 与曲线参数）、顶点、area、bbox、邻接面。",
      "parameters": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "id"
        ],
        "properties": {
          "id": {
            "type": "integer",
            "minimum": 0
          },
          "include_control_points": {
            "type": "boolean"
          }
        }
      }
    },
    {
      "name": "step_list_edges",
      "tier": "P0",
      "description": "按曲线类型、长度、所属面、bbox 筛选边，返回 total/truncated 与边摘要行。",
      "parameters": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "solid": {
            "type": "integer",
            "minimum": 0
          },
          "curve_type": {
            "type": "string"
          },
          "face_id": {
            "type": "integer",
            "minimum": 0
          },
          "bbox": {
            "type": "array",
            "minItems": 6,
            "maxItems": 6,
            "items": {
              "type": "number"
            }
          },
          "limit": {
            "type": "integer",
            "minimum": 1,
            "maximum": 60
          },
          "offset": {
            "type": "integer",
            "minimum": 0
          }
        }
      }
    },
    {
      "name": "step_get_edge",
      "tier": "P0",
      "description": "单边精确参数与邻接：曲线参数、起终点、参数区间、所属面/环、长度。",
      "parameters": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "id"
        ],
        "properties": {
          "id": {
            "type": "integer",
            "minimum": 0
          }
        }
      }
    },
    {
      "name": "step_section",
      "tier": "P0",
      "description": "查看预计算规范截面或指定平面精确剖面；preset 与 point+normal 二选一。",
      "parameters": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "preset": {
            "type": "string",
            "pattern": "^(xy-mid|yz-mid|zx-mid|axial-axis-\\d+)$"
          },
          "point": {
            "type": "array",
            "minItems": 3,
            "maxItems": 3,
            "items": {
              "type": "number"
            }
          },
          "normal": {
            "type": "array",
            "minItems": 3,
            "maxItems": 3,
            "items": {
              "type": "number"
            }
          },
          "solid": {
            "type": "integer",
            "minimum": 0
          },
          "max_loops": {
            "type": "integer",
            "minimum": 1,
            "maximum": 64
          }
        },
        "oneOf": [
          {
            "required": [
              "preset"
            ]
          },
          {
            "required": [
              "point",
              "normal"
            ]
          }
        ]
      }
    },
    {
      "name": "step_band_profiles",
      "tier": "P0",
      "description": "候选轴带分解与精确截面：band 轴向区间、constantCrossSection、最大相对偏差、2D 轮廓 segments、面积。",
      "parameters": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "axis": {
            "type": "string",
            "pattern": "^axis-\\d+$"
          },
          "solid": {
            "type": "integer",
            "minimum": 0
          }
        }
      }
    },
    {
      "name": "step_find_patterns",
      "tier": "P0",
      "description": "重复特征/阵列分组（圆周或线性），返回 count、stepAngleDeg/pitch、radius、center/direction、faceIds。",
      "parameters": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "axis": {
            "type": "string",
            "pattern": "^axis-\\d+$"
          },
          "solid": {
            "type": "integer",
            "minimum": 0
          },
          "kind": {
            "enum": [
              "circular",
              "linear"
            ]
          }
        }
      }
    },
    {
      "name": "step_surface_groups",
      "tier": "P0",
      "description": "同轴曲面组、平行等厚面对、镜像候选。",
      "parameters": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "kind"
        ],
        "properties": {
          "kind": {
            "enum": [
              "coaxial",
              "parallel_pairs",
              "mirror"
            ]
          },
          "solid": {
            "type": "integer",
            "minimum": 0
          }
        }
      }
    },
    {
      "name": "faijs_lookup",
      "tier": "P0",
      "description": "查询 faijs API 精确签名与示例（每次 1–4 个 op）。",
      "parameters": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "ops"
        ],
        "properties": {
          "ops": {
            "type": "array",
            "minItems": 1,
            "maxItems": 4,
            "items": {
              "type": "string",
              "minLength": 1
            }
          },
          "section": {
            "type": "string"
          }
        }
      }
    },
    {
      "name": "submit_structure",
      "tier": "P0",
      "description": "提交结构方案（structure 节点唯一终止工具；服务端按 step-structure@1 内联校验，失败退回重交）。",
      "parameters": {
        "type": "object"
      }
    },
    {
      "name": "commit",
      "tier": "P0",
      "description": "提交一版完整 .fai.js（model 节点唯一写工具，可反复调用；须为 assistant 消息里唯一 tool call，仅 {code}）。",
      "parameters": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "code"
        ],
        "properties": {
          "code": {
            "type": "string",
            "minLength": 1,
            "maxLength": 262144
          }
        }
      }
    },
    {
      "name": "step_inspect_residual",
      "tier": "P1",
      "description": "放大查看自动反馈里的残差（A-B/B-A 区域）。",
      "parameters": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "side"
        ],
        "properties": {
          "side": {
            "enum": [
              "a-b",
              "b-a"
            ]
          },
          "region": {
            "type": "object"
          },
          "solid": {
            "type": "integer",
            "minimum": 0
          }
        }
      }
    },
    {
      "name": "step_extract_engraving",
      "tier": "P1",
      "description": "刻字槽底精确轮廓提取为 faijs sketch 数据。",
      "parameters": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "faceId"
        ],
        "properties": {
          "faceId": {
            "type": "integer",
            "minimum": 0
          }
        }
      }
    },
    {
      "name": "step_snapshot_view",
      "tier": "P1",
      "description": "指定视角/局部截图给模型（仅视觉 A/B 证明收益后启用）。",
      "parameters": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "view": {
            "type": "string"
          },
          "bbox": {
            "type": "array",
            "minItems": 6,
            "maxItems": 6,
            "items": {
              "type": "number"
            }
          }
        }
      }
    },
    {
      "name": "step_section_diff",
      "tier": "P1",
      "description": "当前模型与目标在指定平面的截面差分。",
      "parameters": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "point",
          "normal"
        ],
        "properties": {
          "point": {
            "type": "array",
            "minItems": 3,
            "maxItems": 3,
            "items": {
              "type": "number"
            }
          },
          "normal": {
            "type": "array",
            "minItems": 3,
            "maxItems": 3,
            "items": {
              "type": "number"
            }
          }
        }
      }
    }
  ]
} as const
