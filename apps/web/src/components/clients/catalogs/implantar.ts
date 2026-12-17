import type { ClientsCatalog } from '../clients-catalog';

/** Gerado a partir do inventário do dashboard Grafana IMPLANTAR (uid amQ5Xm0Zz) e do inventário real do NetVision. Não editar manualmente sem atualizar o inventário. */
export const IMPLANTAR_CLIENTS_CATALOG: ClientsCatalog = {
  "operator": "IMPLANTAR",
  "title": "Clientes",
  "description": "Clientes, enlaces e indicadores de tráfego da IMPLANTAR. Catálogo declarativo resolvido contra o inventário real da instalação; agregações multi-interface usam soma com alinhamento temporal estrito.",
  "defaults": {
    "time": {
      "from": "now-24h",
      "to": "now"
    },
    "refresh": "1m"
  },
  "pppoeHost": "BHE-VTA-NE40-BRAS-01",
  "panels": [
    {
      "id": "217",
      "title": "SEMPRE TOTAL",
      "section": "summary",
      "kind": "gauge",
      "order": 1,
      "span": 6,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-VTA-S6750-MPLS-01",
          "interface": "Eth-Trunk10"
        }
      ],
      "gauge": {
        "max": 20000000000.0,
        "thresholds": [
          {
            "color": "blue"
          }
        ]
      }
    },
    {
      "id": "145",
      "title": "PNI Globo 01",
      "section": "summary",
      "kind": "gauge",
      "order": 2,
      "span": 6,
      "height": 7,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4002"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4002"
            }
          ],
          "legend": "LS GLOBO - DOWNLOAD"
        }
      ],
      "gauge": {
        "thresholds": [
          {
            "color": "blue"
          }
        ]
      }
    },
    {
      "id": "131",
      "title": "IX.SP",
      "section": "summary",
      "kind": "gauge",
      "order": 3,
      "span": 6,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "SPO-EQUINIX-6750-MPLS-01",
          "interface": "Eth-Trunk10"
        }
      ],
      "gauge": {
        "max": 100000000000.0,
        "thresholds": [
          {
            "color": "blue"
          },
          {
            "value": 10000000000.0,
            "color": "blue"
          },
          {
            "value": 40000000000.0,
            "color": "#EAB839"
          },
          {
            "value": 68000000000.0,
            "color": "red"
          }
        ]
      }
    },
    {
      "id": "165",
      "title": "CDN NETFLIX 02",
      "section": "summary",
      "kind": "gauge",
      "order": 4,
      "span": 6,
      "height": 7,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4004"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4004"
            }
          ],
          "legend": "LS OCA-NETFLIX-02 - DOWNLOAD"
        }
      ],
      "gauge": {
        "thresholds": [
          {
            "color": "blue"
          }
        ]
      }
    },
    {
      "id": "192",
      "title": "SOMA PNI META",
      "section": "summary",
      "kind": "gauge",
      "order": 5,
      "span": 6,
      "height": 7,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "BHE-VTA-S6750-MPLS-01",
              "interface": "Vlanif4009"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4009"
            }
          ],
          "legend": "PNI_META_4009 + LS PNI_META - DOWNLOAD"
        }
      ],
      "gauge": {
        "max": 1000000000000.0,
        "thresholds": [
          {
            "color": "blue"
          },
          {
            "value": 100000000000.0,
            "color": "#EAB839"
          },
          {
            "value": 160000000000.0,
            "color": "red"
          }
        ]
      }
    },
    {
      "id": "230",
      "title": "SEABORN",
      "section": "summary",
      "kind": "gauge",
      "order": 6,
      "span": 6,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "SPO-EQUINIX-6750-MPLS-01",
          "interface": "100GE1/0/5"
        }
      ],
      "gauge": {
        "max": 99999999999.0,
        "thresholds": [
          {
            "color": "blue"
          },
          {
            "value": 0.0,
            "color": "blue"
          },
          {
            "value": 75000000000.0,
            "color": "yellow"
          },
          {
            "value": 90000000000.0,
            "color": "red"
          }
        ]
      }
    },
    {
      "id": "132",
      "title": "Tuddo Telecom",
      "section": "summary",
      "kind": "gauge",
      "order": 7,
      "span": 6,
      "height": 7,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.4066"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4066"
            }
          ],
          "legend": "TUDDO - DOWNLOAD"
        }
      ],
      "gauge": {
        "max": 30000000000.0,
        "thresholds": [
          {
            "color": "blue"
          },
          {
            "value": 5000000000.0,
            "color": "blue"
          },
          {
            "value": 9000000000.0,
            "color": "red"
          },
          {
            "value": 75000000000.0,
            "color": "yellow"
          }
        ]
      }
    },
    {
      "id": "164",
      "title": "CDN NETFLIX 01",
      "section": "summary",
      "kind": "gauge",
      "order": 8,
      "span": 6,
      "height": 7,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4001"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4001"
            }
          ],
          "legend": "LS OCA-NETFLIX-01 - DOWNLOAD"
        }
      ],
      "gauge": {
        "thresholds": [
          {
            "color": "blue"
          }
        ]
      }
    },
    {
      "id": "241",
      "title": "IX BH",
      "section": "summary",
      "kind": "gauge",
      "order": 9,
      "span": 6,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-VTA-6730-MPLS-01",
          "interface": "Eth-Trunk11"
        }
      ],
      "gauge": {
        "thresholds": [
          {
            "color": "blue"
          }
        ]
      }
    },
    {
      "id": "144",
      "title": "PNI Globo 02",
      "section": "summary",
      "kind": "gauge",
      "order": 10,
      "span": 6,
      "height": 7,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4003"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4003"
            }
          ],
          "legend": "LS GLOBO-02 - DOWNLOAD"
        }
      ],
      "gauge": {
        "thresholds": [
          {
            "color": "blue"
          }
        ]
      }
    },
    {
      "id": "185",
      "title": "PNI GOOGLE",
      "section": "summary",
      "kind": "gauge",
      "order": 11,
      "span": 6,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "NE8-IXBR",
          "interface": "Eth-Trunk1.4005"
        }
      ],
      "gauge": {
        "max": 20000000000.0,
        "thresholds": [
          {
            "color": "blue"
          },
          {
            "value": 10000000000.0,
            "color": "#EAB839"
          },
          {
            "value": 170000000000.0,
            "color": "#6ED0E0"
          }
        ]
      }
    },
    {
      "id": "166",
      "title": "CDN GGC01",
      "section": "summary",
      "kind": "gauge",
      "order": 12,
      "span": 6,
      "height": 7,
      "compatibility": "PARTIAL",
      "limitation": "Interface mapeada sem amostras recentes no período.",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "NE8-IXBR",
          "interface": "Eth-Trunk1.4000"
        }
      ],
      "gauge": {
        "thresholds": [
          {
            "color": "blue"
          }
        ]
      }
    },
    {
      "id": "298",
      "title": "TUDDO IP",
      "section": "top",
      "kind": "timeseries",
      "order": 13,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.4066"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4066"
            }
          ],
          "legend": "TUDDO - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.4066"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4066"
            }
          ],
          "legend": "TUDDO - UPLOAD"
        }
      ]
    },
    {
      "id": "289",
      "title": "CIRION 200G",
      "section": "top",
      "kind": "timeseries",
      "order": 14,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3998"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3998"
            }
          ],
          "legend": "CIRION - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3998"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3998"
            }
          ],
          "legend": "CIRION - UPLOAD"
        }
      ]
    },
    {
      "id": "299",
      "title": "SEABORN BH ONDEMAND 100G",
      "section": "top",
      "kind": "timeseries",
      "order": 15,
      "span": 12,
      "height": 7,
      "compatibility": "PARTIAL",
      "limitation": "Série atual RX/TX exibida; comparação com 24h antes (timeShift) não suportada.",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-VTA-S6750-MPLS-01",
          "interface": "Eth-Trunk37"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "BHE-VTA-S6750-MPLS-01",
          "interface": "Eth-Trunk37"
        }
      ]
    },
    {
      "id": "297",
      "title": "SEABORN 100G",
      "section": "top",
      "kind": "timeseries",
      "order": 16,
      "span": 12,
      "height": 7,
      "compatibility": "PARTIAL",
      "limitation": "Série atual RX/TX exibida; comparação com 24h antes (timeShift) não suportada.",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.2593"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.2593"
            }
          ],
          "legend": "IP-SEABORN - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.2593"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.2593"
            }
          ],
          "legend": "IP-SEABORN - UPLOAD"
        }
      ]
    },
    {
      "id": "236",
      "title": "CPTZ - MITIGAÇÃO",
      "section": "top",
      "kind": "timeseries",
      "order": 17,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.2193"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.2193"
            }
          ],
          "legend": "COMPUTIZE MITIGACAO - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.2193"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.2193"
            }
          ],
          "legend": "COMPUTIZE MITIGACAO - UPLOAD"
        }
      ]
    },
    {
      "id": "189",
      "title": "PORTA SP4 ELETRONET 200G",
      "section": "top",
      "kind": "timeseries",
      "order": 18,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "SPO-EQUINIX-6750-MPLS-01",
          "interface": "100GE1/0/2"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "SPO-EQUINIX-6750-MPLS-01",
          "interface": "100GE1/0/2"
        }
      ]
    },
    {
      "id": "283",
      "title": "PORTA IX SP 100G",
      "section": "top",
      "kind": "timeseries",
      "order": 19,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "SPO-EQUINIX-6750-MPLS-01",
          "interface": "100GE1/0/3"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "SPO-EQUINIX-6750-MPLS-01",
          "interface": "100GE1/0/3"
        }
      ]
    },
    {
      "id": "231",
      "title": "TRANSPORTE SP4 TUDDO TELECOM 100G",
      "section": "top",
      "kind": "timeseries",
      "order": 20,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "SPO-EQUINIX-6750-MPLS-01",
          "interface": "100GE1/0/4"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "SPO-EQUINIX-6750-MPLS-01",
          "interface": "100GE1/0/4"
        }
      ]
    },
    {
      "id": "81",
      "title": "NETFLIX",
      "section": "links",
      "kind": "timeseries",
      "order": 21,
      "span": 12,
      "height": 7,
      "compatibility": "PARTIAL",
      "limitation": "Série atual RX/TX exibida; comparação com 24h antes (timeShift) não suportada.",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "VTA-MX204-BGP-01",
          "interface": "ae0.4001"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "VTA-MX204-BGP-01",
          "interface": "ae0.4001"
        }
      ]
    },
    {
      "id": "250",
      "title": "IX BH - SEMPRE",
      "section": "links",
      "kind": "timeseries",
      "order": 22,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-VTA-6730-MPLS-01",
          "interface": "Eth-Trunk11"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "BHE-VTA-6730-MPLS-01",
          "interface": "Eth-Trunk11"
        }
      ]
    },
    {
      "id": "142",
      "title": "PNI Globo 02",
      "section": "links",
      "kind": "timeseries",
      "order": 23,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4003"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4003"
            }
          ],
          "legend": "LS GLOBO-02 - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4003"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4003"
            }
          ],
          "legend": "LS GLOBO-02 - UPLOAD"
        }
      ]
    },
    {
      "id": "148",
      "title": "NETFLIX-02",
      "section": "links",
      "kind": "timeseries",
      "order": 24,
      "span": 12,
      "height": 7,
      "compatibility": "PARTIAL",
      "limitation": "Série atual RX/TX exibida; comparação com 24h antes (timeShift) não suportada.",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4004"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4004"
            }
          ],
          "legend": "LS OCA-NETFLIX-02 - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4004"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4004"
            }
          ],
          "legend": "LS OCA-NETFLIX-02 - UPLOAD"
        }
      ]
    },
    {
      "id": "291",
      "title": "PNI Globo 01",
      "section": "links",
      "kind": "timeseries",
      "order": 25,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4002"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4002"
            }
          ],
          "legend": "LS GLOBO - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4002"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4002"
            }
          ],
          "legend": "LS GLOBO - UPLOAD"
        }
      ]
    },
    {
      "id": "133",
      "title": "IX-SP-V6",
      "section": "links",
      "kind": "timeseries",
      "order": 26,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.3894"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3894"
            }
          ],
          "legend": "LS IX-SP-V6 - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.3894"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3894"
            }
          ],
          "legend": "LS IX-SP-V6 - UPLOAD"
        }
      ]
    },
    {
      "id": "149",
      "title": "NETFLIX-TOTAL",
      "section": "links",
      "kind": "timeseries",
      "order": 27,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4001"
            },
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4004"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4001"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4004"
            }
          ],
          "legend": "LS OCA-NETFLIX-01 + LS OCA-NETFLIX-02 - DOWNLOAD"
        }
      ]
    },
    {
      "id": "296",
      "title": "IX-SP-V4",
      "section": "links",
      "kind": "timeseries",
      "order": 28,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.3893"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3893"
            }
          ],
          "legend": "LS IX-SP-VOGEL-V4 - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.3893"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3893"
            }
          ],
          "legend": "LS IX-SP-VOGEL-V4 - UPLOAD"
        }
      ]
    },
    {
      "id": "247",
      "title": "PNI META",
      "section": "links",
      "kind": "timeseries",
      "order": 29,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "SPO-EQUINIX-6750-MPLS-01",
          "interface": "Eth-Trunk14"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "SPO-EQUINIX-6750-MPLS-01",
          "interface": "Eth-Trunk14"
        }
      ]
    },
    {
      "id": "300",
      "title": "GGC 50GB",
      "section": "links",
      "kind": "timeseries",
      "order": 30,
      "span": 12,
      "height": 7,
      "compatibility": "PARTIAL",
      "limitation": "Série atual RX/TX exibida; comparação com 24h antes (timeShift) não suportada.",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4010"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4010"
            }
          ],
          "legend": "LS GGC-50GB - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4010"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4010"
            }
          ],
          "legend": "LS GGC-50GB - UPLOAD"
        }
      ]
    },
    {
      "id": "180",
      "title": "IPV4 TOTAL - Grandella",
      "section": "links",
      "kind": "timeseries",
      "order": 31,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-VTA-NE40-BRAS-01",
          "interface": "Virtual-Ethernet0/2/101.700"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "BHE-VTA-NE40-BRAS-01",
          "interface": "Virtual-Ethernet0/2/101.700"
        }
      ]
    },
    {
      "id": "20",
      "title": "PNI GOOGLE 01",
      "section": "links",
      "kind": "timeseries",
      "order": 32,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "SPO-EQUINIX-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/2"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "SPO-EQUINIX-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/2"
        }
      ]
    },
    {
      "id": "106",
      "title": "Ether-trunk 10 - 200G",
      "section": "links",
      "kind": "timeseries",
      "order": 33,
      "span": 12,
      "height": 7,
      "compatibility": "PARTIAL",
      "limitation": "Série atual RX/TX exibida; comparação com 24h antes (timeShift) não suportada.",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-VTA-S6750-MPLS-01",
          "interface": "Eth-Trunk1"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "BHE-VTA-S6750-MPLS-01",
          "interface": "Eth-Trunk1"
        }
      ]
    },
    {
      "id": "226",
      "title": "PNI GOOGLE 02",
      "section": "links",
      "kind": "timeseries",
      "order": 34,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "SPO-EQUINIX-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/6"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "SPO-EQUINIX-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/6"
        }
      ]
    },
    {
      "id": "39",
      "title": "A10",
      "section": "links",
      "kind": "timeseries",
      "order": 35,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-VTA-NE40-BRAS-01",
          "interface": "Eth-Trunk4"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-VTA-NE40-BRAS-01",
          "interface": "Eth-Trunk5"
        }
      ]
    },
    {
      "id": "12",
      "title": "IPV6 TOTAL - Grandella",
      "section": "links",
      "kind": "timeseries",
      "order": 36,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-VTA-NE40-BRAS-01",
          "interface": "Virtual-Ethernet0/2/101.800"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "BHE-VTA-NE40-BRAS-01",
          "interface": "Virtual-Ethernet0/2/101.800"
        }
      ]
    },
    {
      "id": "294",
      "title": "A10 SABARA",
      "section": "links",
      "kind": "timeseries",
      "order": 37,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "SBA-GEN-6730-MPLS-01",
          "interface": "Eth-Trunk33"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "SBA-GEN-6730-MPLS-01",
          "interface": "Eth-Trunk33"
        }
      ]
    },
    {
      "id": "93",
      "title": "TOTAL OLT GRANDELLA",
      "section": "links",
      "kind": "timeseries",
      "order": 38,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-VTA-NE40-BRAS-01",
          "interface": "Eth-Trunk3.300"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "BHE-VTA-NE40-BRAS-01",
          "interface": "Eth-Trunk3.300"
        }
      ]
    },
    {
      "id": "55",
      "title": "TOTAL OLT SANTA MARIA",
      "section": "links",
      "kind": "timeseries",
      "order": 39,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-VTA-NE40-BRAS-01",
          "interface": "Eth-Trunk3.2500"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "BHE-VTA-NE40-BRAS-01",
          "interface": "Eth-Trunk3.2500"
        }
      ]
    },
    {
      "id": "83",
      "title": "TELMIG ACA",
      "section": "links",
      "kind": "timeseries",
      "order": 40,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-LIKEE-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/2"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "BHE-LIKEE-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/2"
        }
      ]
    },
    {
      "id": "30",
      "title": "TOTAL OLT VISTA ALEGRE",
      "section": "links",
      "kind": "timeseries",
      "order": 41,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-VTA-6730-MPLS-03",
          "interface": "Eth-Trunk1"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "BHE-VTA-6730-MPLS-03",
          "interface": "Eth-Trunk1"
        }
      ]
    },
    {
      "id": "26",
      "title": "Clientes NE40",
      "section": "links",
      "kind": "stat",
      "order": 43,
      "span": 12,
      "height": 7,
      "compatibility": "PARTIAL",
      "limitation": "Histórico PPPoE indisponível; exibindo apenas o valor atual da coleta SNMP.",
      "description": "Valor atual de clientes PPPoE conectados no BRAS; histórico indisponível (PPPOE_HISTORY_DISABLED).",
      "queries": [
        {
          "refId": "A",
          "metric": "device.ppp.online",
          "kind": "device",
          "host": "BHE-VTA-NE40-BRAS-01",
          "legend": "Clientes PPPoE conectados"
        }
      ]
    },
    {
      "id": "169",
      "title": "TELMIG BKP",
      "section": "links",
      "kind": "timeseries",
      "order": 44,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "SBA-GEN-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/1"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "SBA-GEN-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/1"
        }
      ]
    },
    {
      "id": "42",
      "title": "UNE CDN",
      "section": "links",
      "kind": "timeseries",
      "order": 45,
      "span": 12,
      "height": 7,
      "compatibility": "PARTIAL",
      "limitation": "Interface mapeada sem amostras recentes no período.",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "NE8-IXBR",
          "interface": "Eth-Trunk1.3048"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "NE8-IXBR",
          "interface": "Eth-Trunk1.3048"
        }
      ]
    },
    {
      "id": "221",
      "title": "UNE IP",
      "section": "links",
      "kind": "timeseries",
      "order": 46,
      "span": 12,
      "height": 7,
      "compatibility": "PARTIAL",
      "limitation": "Interface mapeada sem amostras recentes no período.",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-VTA-F1A-BGP-01",
          "interface": "Eth-Trunk1.3501"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "BHE-VTA-F1A-BGP-01",
          "interface": "Eth-Trunk1.3501"
        }
      ]
    },
    {
      "id": "96",
      "title": "FALCONNET CDN",
      "section": "links",
      "kind": "timeseries",
      "order": 47,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.1505"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.1505"
            }
          ],
          "legend": "LS FALCONNET - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.1505"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.1505"
            }
          ],
          "legend": "LS FALCONNET - UPLOAD"
        }
      ]
    },
    {
      "id": "290",
      "title": "FALCONNET IP",
      "section": "links",
      "kind": "timeseries",
      "order": 48,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3007"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3007"
            }
          ],
          "legend": "LINK_IP_FALCONNET - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3007"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3007"
            }
          ],
          "legend": "LINK_IP_FALCONNET - UPLOAD"
        }
      ]
    },
    {
      "id": "168",
      "title": "Play Conect",
      "section": "links",
      "kind": "timeseries",
      "order": 49,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "IIE-VSR-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/3"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "IIE-VSR-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/3"
        }
      ]
    },
    {
      "id": "88",
      "title": "WF_REDES (IMPLANTAR)",
      "section": "links",
      "kind": "timeseries",
      "order": 50,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-VTA-NE40-BRAS-01",
          "interface": "Eth-Trunk3.2600"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "BHE-VTA-NE40-BRAS-01",
          "interface": "Eth-Trunk3.2600"
        }
      ]
    },
    {
      "id": "204",
      "title": "SOLID SECURITY BACKUP",
      "section": "links",
      "kind": "timeseries",
      "order": 51,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "IIE-VSR-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/13"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "IIE-VSR-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/13"
        }
      ]
    },
    {
      "id": "90",
      "title": "GTVI_TELECOM",
      "section": "links",
      "kind": "timeseries",
      "order": 52,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.1035"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.1035"
            }
          ],
          "legend": "GTVI_TELECOM - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.1035"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.1035"
            }
          ],
          "legend": "GTVI_TELECOM - UPLOAD"
        }
      ]
    },
    {
      "id": "188",
      "title": "LIVENET SOMA",
      "section": "links",
      "kind": "timeseries",
      "order": 53,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "RNS-FLOR-6730-MPLS-01",
          "interface": "Eth-Trunk16"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "RNS-FLOR-6730-MPLS-01",
          "interface": "Eth-Trunk16"
        }
      ]
    },
    {
      "id": "105",
      "title": "Hyperfibra CEASA",
      "section": "links",
      "kind": "timeseries",
      "order": 54,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "CEM-CEASA-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/2"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "CEM-CEASA-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/2"
        }
      ]
    },
    {
      "id": "214",
      "title": "GMNET_CEASA",
      "section": "links",
      "kind": "timeseries",
      "order": 55,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "CEM-CEN-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/7"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "CEM-CEN-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/7"
        }
      ]
    },
    {
      "id": "137",
      "title": "LIKEE",
      "section": "links",
      "kind": "timeseries",
      "order": 56,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-LIKEE-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/20"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "BHE-LIKEE-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/20"
        }
      ]
    },
    {
      "id": "213",
      "title": "BHNET TELECOM_CEASA",
      "section": "links",
      "kind": "timeseries",
      "order": 57,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "CEM-CEN-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/9"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "CEM-CEN-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/9"
        }
      ]
    },
    {
      "id": "163",
      "title": "UAY_NET L2L",
      "section": "links",
      "kind": "timeseries",
      "order": 58,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "RNS-FLOR-6730-MPLS-01",
          "interface": "Vlanif3048"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "RNS-FLOR-6730-MPLS-01",
          "interface": "Vlanif3048"
        }
      ]
    },
    {
      "id": "219",
      "title": "ITOP-BH",
      "section": "links",
      "kind": "timeseries",
      "order": 59,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3045"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3045"
            }
          ],
          "legend": "ITOP - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3045"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3045"
            }
          ],
          "legend": "ITOP - UPLOAD"
        }
      ]
    },
    {
      "id": "112",
      "title": "UAY_NET IP",
      "section": "links",
      "kind": "timeseries",
      "order": 60,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.1508"
            },
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3023"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.1508"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3023"
            }
          ],
          "legend": "UAY_NET + UAY-RBN - UPLOAD"
        }
      ]
    },
    {
      "id": "225",
      "title": "RHEOLI IBIRITÉ",
      "section": "links",
      "kind": "timeseries",
      "order": 61,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "IIE-VSR-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/16"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "IIE-VSR-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/16"
        }
      ]
    },
    {
      "id": "122",
      "title": "HORIZONTE-IP LIKEE",
      "section": "links",
      "kind": "timeseries",
      "order": 62,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-LIKEE-6730-MPLS-01",
          "interface": "Eth-Trunk12"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "BHE-LIKEE-6730-MPLS-01",
          "interface": "Eth-Trunk12"
        }
      ]
    },
    {
      "id": "235",
      "title": "GMNET TELECOM",
      "section": "links",
      "kind": "timeseries",
      "order": 63,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3042"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3042"
            }
          ],
          "legend": "GM_TELECOM_CEASA_10GB - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3042"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3042"
            }
          ],
          "legend": "GM_TELECOM_CEASA_10GB - UPLOAD"
        },
        {
          "refId": "C",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3047"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3047"
            }
          ],
          "legend": "GM_TELECOM_CEASA_IPV6 - DOWNLOAD"
        },
        {
          "refId": "D",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3047"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3047"
            }
          ],
          "legend": "GM_TELECOM_CEASA_IPV6 - UPLOAD"
        }
      ]
    },
    {
      "id": "248",
      "title": "HORIZONTE-IP GNR",
      "section": "links",
      "kind": "timeseries",
      "order": 64,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "SBA-GEN-6730-MPLS-01",
          "interface": "Eth-Trunk17"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "SBA-GEN-6730-MPLS-01",
          "interface": "Eth-Trunk17"
        }
      ]
    },
    {
      "id": "229",
      "title": "X-TUDO",
      "section": "links",
      "kind": "timeseries",
      "order": 65,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-VTA-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/6"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "BHE-VTA-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/6"
        }
      ]
    },
    {
      "id": "123",
      "title": "Hyper X Telecom",
      "section": "links",
      "kind": "timeseries",
      "order": 66,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-VTA-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/1"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "BHE-VTA-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/1"
        }
      ]
    },
    {
      "id": "222",
      "title": "RHEOLI Barreiro",
      "section": "links",
      "kind": "timeseries",
      "order": 67,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "IIE-VSR-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/12"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "IIE-VSR-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/12"
        }
      ]
    },
    {
      "id": "140",
      "title": "CDB TELECOM PRINCIPAL",
      "section": "links",
      "kind": "timeseries",
      "order": 68,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-LIKEE-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/3"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "BHE-LIKEE-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/3"
        }
      ]
    },
    {
      "id": "227",
      "title": "TOPUM INDEPENDECIA",
      "section": "links",
      "kind": "timeseries",
      "order": 69,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "IIE-VSR-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/5"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "IIE-VSR-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/5"
        }
      ]
    },
    {
      "id": "228",
      "title": "CDB TELECOM BACKUP",
      "section": "links",
      "kind": "timeseries",
      "order": 70,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "BHE-VTA-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/48"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-VTA-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/48"
        }
      ]
    },
    {
      "id": "141",
      "title": "VESPERTECH TELECOM",
      "section": "links",
      "kind": "timeseries",
      "order": 72,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "SBA-GEN-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/14"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "SBA-GEN-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/14"
        }
      ]
    },
    {
      "id": "126",
      "title": "Implantar Provedor",
      "section": "links",
      "kind": "timeseries",
      "order": 73,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-VTA-F1A-BGP-01",
          "interface": "Eth-Trunk1.1000"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "BHE-VTA-F1A-BGP-01",
          "interface": "Eth-Trunk1.1000"
        }
      ]
    },
    {
      "id": "271",
      "title": "SOMA AGLINK IP",
      "section": "links",
      "kind": "timeseries",
      "order": 74,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3058"
            },
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3059"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3058"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3059"
            }
          ],
          "legend": "AGLINK-IPV4_10GB + AGLINK-IPV6 - UPLOAD"
        }
      ]
    },
    {
      "id": "193",
      "title": "SAM24H",
      "section": "links",
      "kind": "timeseries",
      "order": 75,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3036"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3036"
            }
          ],
          "legend": "SAM-01 - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3036"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3036"
            }
          ],
          "legend": "SAM-01 - UPLOAD"
        },
        {
          "refId": "C",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3037"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3037"
            }
          ],
          "legend": "SAM-02 - DOWNLOAD"
        },
        {
          "refId": "D",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3037"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3037"
            }
          ],
          "legend": "SAM-02 - UPLOAD"
        }
      ]
    },
    {
      "id": "267",
      "title": "73S Telecom",
      "section": "links",
      "kind": "timeseries",
      "order": 76,
      "span": 12,
      "height": 8,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3534"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3534"
            }
          ],
          "legend": "73S TELECOM IP_40GB - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3534"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3534"
            }
          ],
          "legend": "73S TELECOM IP_40GB - UPLOAD"
        }
      ]
    },
    {
      "id": "203",
      "title": "ITOP SETE LAGOAS IP",
      "section": "links",
      "kind": "timeseries",
      "order": 77,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.1826"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.1826"
            }
          ],
          "legend": "ITOP-IP-LASTMILE-CENTURY - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.1826"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.1826"
            }
          ],
          "legend": "ITOP-IP-LASTMILE-CENTURY - UPLOAD"
        }
      ]
    },
    {
      "id": "286",
      "title": "ITOP SETE LAGOAS CONFINADO",
      "section": "links",
      "kind": "timeseries",
      "order": 79,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.1827"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.1827"
            }
          ],
          "legend": "LS ITOP-CONFINADO-LASTMILE-CENTURY - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.1827"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.1827"
            }
          ],
          "legend": "LS ITOP-CONFINADO-LASTMILE-CENTURY - UPLOAD"
        }
      ]
    },
    {
      "id": "273",
      "title": "INFINIT IP - Esmeraldas",
      "section": "links",
      "kind": "timeseries",
      "order": 80,
      "span": 12,
      "height": 8,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3074"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3074"
            }
          ],
          "legend": "IP-INFINIT-LASTMILE-CENTURY - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3074"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3074"
            }
          ],
          "legend": "IP-INFINIT-LASTMILE-CENTURY - UPLOAD"
        }
      ]
    },
    {
      "id": "154",
      "title": "REDEWORKS IP",
      "section": "links",
      "kind": "timeseries",
      "order": 81,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3019"
            },
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3021"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3019"
            }
          ],
          "legend": "REDE-NETWORKS-IP - UPLOAD"
        }
      ]
    },
    {
      "id": "202",
      "title": "SOLID SECURITY PRINCIPAL",
      "section": "links",
      "kind": "timeseries",
      "order": 82,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-VTA-6730-MPLS-01",
          "interface": "Eth-Trunk27"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "BHE-VTA-6730-MPLS-01",
          "interface": "Eth-Trunk27"
        }
      ]
    },
    {
      "id": "280",
      "title": "INFINIT CONFINADO - Esmeraldas",
      "section": "links",
      "kind": "timeseries",
      "order": 83,
      "span": 12,
      "height": 8,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.3075"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3075"
            }
          ],
          "legend": "LS CONFINADO-INFINIT-LASTMILE-CENTURY - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.3075"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3075"
            }
          ],
          "legend": "LS CONFINADO-INFINIT-LASTMILE-CENTURY - UPLOAD"
        }
      ]
    },
    {
      "id": "220",
      "title": "TOPUM TELECOM",
      "section": "links",
      "kind": "timeseries",
      "order": 84,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "IIE-VSR-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/14"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "IIE-VSR-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/14"
        }
      ]
    },
    {
      "id": "281",
      "title": "SUPERNET",
      "section": "links",
      "kind": "timeseries",
      "order": 85,
      "span": 12,
      "height": 8,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-LIKEE-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/6"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "BHE-LIKEE-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/6"
        }
      ]
    },
    {
      "id": "224",
      "title": "HMS Projetos",
      "section": "links",
      "kind": "timeseries",
      "order": 86,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "IIE-VSR-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/15"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "IIE-VSR-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/15"
        }
      ]
    },
    {
      "id": "285",
      "title": "INFINITY TELECOM - CEASA",
      "section": "links",
      "kind": "timeseries",
      "order": 87,
      "span": 12,
      "height": 8,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "CEM-CEASA-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/3"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "CEM-CEASA-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/3"
        }
      ]
    },
    {
      "id": "249",
      "title": "Monteiro de Castro",
      "section": "links",
      "kind": "timeseries",
      "order": 88,
      "span": 12,
      "height": 7,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "SBA-GEN-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/6"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "SBA-GEN-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/6"
        }
      ]
    },
    {
      "id": "284",
      "title": "JUSTNET TELECOM",
      "section": "links",
      "kind": "timeseries",
      "order": 89,
      "span": 12,
      "height": 8,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-MQT-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/6"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "BHE-MQT-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/6"
        }
      ]
    },
    {
      "id": "278",
      "title": "MIX TELECOM",
      "section": "links",
      "kind": "timeseries",
      "order": 90,
      "span": 12,
      "height": 8,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "CEM-CEASA-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/15"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "CEM-CEASA-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/15"
        }
      ]
    },
    {
      "id": "288",
      "title": "NET 7 Fibra",
      "section": "links",
      "kind": "timeseries",
      "order": 91,
      "span": 12,
      "height": 8,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3499"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3499"
            }
          ],
          "legend": "3499-7FIBRA-LASTMILE-SEMPRE - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3499"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3499"
            }
          ],
          "legend": "3499-7FIBRA-LASTMILE-SEMPRE - UPLOAD"
        }
      ]
    },
    {
      "id": "274",
      "title": "FAST TELECOM",
      "section": "links",
      "kind": "timeseries",
      "order": 92,
      "span": 12,
      "height": 8,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3066"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3066"
            }
          ],
          "legend": "FAST TELECOM_10G - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3066"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3066"
            }
          ],
          "legend": "FAST TELECOM_10G - UPLOAD"
        }
      ]
    },
    {
      "id": "292",
      "title": "L2L BLFIBRA - COMPUTIZE",
      "section": "links",
      "kind": "timeseries",
      "order": 93,
      "span": 12,
      "height": 8,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "SPO-EQUINIX-6730-MPLS-01",
          "interface": "100GE0/0/1.3110"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "SPO-EQUINIX-6730-MPLS-01",
          "interface": "100GE0/0/1.3110"
        }
      ]
    },
    {
      "id": "279",
      "title": "PONTUAL NET TELECOM",
      "section": "links",
      "kind": "timeseries",
      "order": 94,
      "span": 12,
      "height": 8,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-MQT-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/5"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "BHE-MQT-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/5"
        }
      ]
    },
    {
      "id": "295",
      "title": "TITAM NET",
      "section": "links",
      "kind": "timeseries",
      "order": 95,
      "span": 12,
      "height": 8,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "IIE-VSR-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/9"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "IIE-VSR-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/9"
        }
      ]
    },
    {
      "id": "282",
      "title": "MUVVI TELECOM",
      "section": "links",
      "kind": "timeseries",
      "order": 96,
      "span": 12,
      "height": 8,
      "compatibility": "FULL",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.1755"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.1755"
            }
          ],
          "legend": "MUVVI TELECOM - L2L SEMPRE - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.1755"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.1755"
            }
          ],
          "legend": "MUVVI TELECOM - L2L SEMPRE - UPLOAD"
        }
      ]
    },
    {
      "id": "287",
      "title": "NJ LOURENÇO - CMBH",
      "section": "links",
      "kind": "timeseries",
      "order": 97,
      "span": 12,
      "height": 8,
      "compatibility": "FULL",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "SBA-GEN-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/12"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "SBA-GEN-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/12"
        }
      ]
    },
    {
      "id": "301",
      "title": "Soma Total dos Links",
      "section": "footer",
      "kind": "timeseries",
      "order": 98,
      "span": 24,
      "height": 9,
      "compatibility": "FULL",
      "description": "Soma real multi-interface (RX e TX) das 13 VLANs de uplinks, com alinhamento temporal estrito: intervalos sem todos os membros viram lacuna.",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.2593"
            },
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.2596"
            },
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3998"
            },
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.4066"
            },
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.1041"
            },
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.1042"
            },
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.3893"
            },
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.3894"
            },
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4002"
            },
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4003"
            },
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4005"
            },
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4008"
            },
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4009"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.1042"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.2593"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3893"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3894"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3998"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4002"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4003"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4005"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4008"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4009"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4066"
            }
          ],
          "legend": "DOWNLOAD (SOMA)"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.2593"
            },
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.2596"
            },
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.3998"
            },
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.4066"
            },
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.1041"
            },
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.1042"
            },
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.3893"
            },
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.3894"
            },
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4002"
            },
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4003"
            },
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4005"
            },
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4008"
            },
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4009"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.1042"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.2593"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3893"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3894"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.3998"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4002"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4003"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4005"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4008"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4009"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4066"
            }
          ],
          "legend": "UPLOAD (SOMA)"
        }
      ]
    }
  ],
  "row48": [
    {
      "id": "275",
      "title": "Soma Total",
      "section": "row48",
      "kind": "unavailable",
      "order": 0,
      "span": 12,
      "height": 4,
      "compatibility": "DEPENDENT",
      "limitation": "Item calculado Zabbix 'SomaTotal' em BHE-VTA-F1A-BGP-01; não existe métrica equivalente no NetVision.",
      "unavailableReason": "Item calculado Zabbix 'SomaTotal' em BHE-VTA-F1A-BGP-01; não existe métrica equivalente no NetVision."
    },
    {
      "id": "255",
      "title": "ENERGIA IBIRTÉ",
      "section": "row48",
      "kind": "status",
      "order": 1,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "interface",
          "host": "IIE-VSR-6730-MPLS-01",
          "interface": "MEth0/0/1"
        }
      ],
      "limitation": "Status operacional atual da interface; sem série histórica de status no catálogo de gráficos."
    },
    {
      "id": "265",
      "title": "ENERGIA SANTA MARIA",
      "section": "row48",
      "kind": "unavailable",
      "order": 2,
      "span": 12,
      "height": 4,
      "compatibility": "DEPENDENT",
      "limitation": "Host 'ENERGIA POP SANTA MARIA' não cadastrado no NetVision; item Zabbix 'ICMP ping' não existe como métrica.",
      "unavailableReason": "Host 'ENERGIA POP SANTA MARIA' não cadastrado no NetVision; item Zabbix 'ICMP ping' não existe como métrica."
    },
    {
      "id": "251",
      "title": "ENERGIA ACAIACA",
      "section": "row48",
      "kind": "status",
      "order": 3,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "interface",
          "host": "BHE-LIKEE-6730-MPLS-01",
          "interface": "MEth0/0/1"
        }
      ],
      "limitation": "Status operacional atual da interface; sem série histórica de status no catálogo de gráficos."
    },
    {
      "id": "252",
      "title": "ENERGIA SABARA",
      "section": "row48",
      "kind": "status",
      "order": 4,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "interface",
          "host": "SBA-GEN-6730-MPLS-01",
          "interface": "MEth0/0/1"
        }
      ],
      "limitation": "Status operacional atual da interface; sem série histórica de status no catálogo de gráficos."
    },
    {
      "id": "253",
      "title": "ENERGIA VISTA ALEGRE",
      "section": "row48",
      "kind": "unavailable",
      "order": 5,
      "span": 12,
      "height": 4,
      "compatibility": "DEPENDENT",
      "limitation": "Host 'DMZ SERVIDORES E TELEFONIA' não cadastrado no NetVision; sem interface ether8(ENERGIA_VISTA_ALEGRE) mapeada.",
      "unavailableReason": "Host 'DMZ SERVIDORES E TELEFONIA' não cadastrado no NetVision; sem interface ether8(ENERGIA_VISTA_ALEGRE) mapeada."
    },
    {
      "id": "254",
      "title": "ENERGIA GLORIA",
      "section": "row48",
      "kind": "unavailable",
      "order": 6,
      "span": 12,
      "height": 4,
      "compatibility": "DEPENDENT",
      "limitation": "Host 'BHE-GLOR-6720-MPLS-01' não cadastrado no NetVision.",
      "unavailableReason": "Host 'BHE-GLOR-6720-MPLS-01' não cadastrado no NetVision."
    },
    {
      "id": "152",
      "title": "ENERGIA CEASA",
      "section": "row48",
      "kind": "status",
      "order": 7,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "interface",
          "host": "CEM-CEASA-6730-MPLS-01",
          "interface": "MEth0/0/1"
        }
      ],
      "limitation": "Status operacional atual da interface; sem série histórica de status no catálogo de gráficos."
    },
    {
      "id": "258",
      "title": "VTA X BIRITÉ",
      "section": "row48",
      "kind": "status",
      "order": 8,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "device",
          "host": "BHE-VTA-6730-MPLS-02"
        }
      ],
      "limitation": "Host existe sem interfaces cadastradas; exibindo apenas o status do equipamento."
    },
    {
      "id": "259",
      "title": "VTA X LIKEE",
      "section": "row48",
      "kind": "status",
      "order": 9,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "device",
          "host": "BHE-VTA-6730-MPLS-02"
        }
      ],
      "limitation": "Host existe sem interfaces cadastradas; exibindo apenas o status do equipamento."
    },
    {
      "id": "263",
      "title": "LIKKE X SABARÁ",
      "section": "row48",
      "kind": "status",
      "order": 10,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "interface",
          "host": "BHE-LIKEE-6730-MPLS-01",
          "interface": "100GE0/0/3"
        }
      ],
      "limitation": "Status operacional atual da interface; sem série histórica de status no catálogo de gráficos."
    },
    {
      "id": "260",
      "title": "CEASA X VTA",
      "section": "row48",
      "kind": "status",
      "order": 11,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "interface",
          "host": "CEM-CEASA-6730-MPLS-01",
          "interface": "100GE0/0/1"
        }
      ],
      "limitation": "Status operacional atual da interface; sem série histórica de status no catálogo de gráficos."
    },
    {
      "id": "261",
      "title": "CEASA X NEVES",
      "section": "row48",
      "kind": "status",
      "order": 12,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "interface",
          "host": "CEM-CEASA-6730-MPLS-01",
          "interface": "100GE0/0/3"
        }
      ],
      "limitation": "Status operacional atual da interface; sem série histórica de status no catálogo de gráficos."
    },
    {
      "id": "262",
      "title": "NEVES X IBIRITÉ",
      "section": "row48",
      "kind": "status",
      "order": 13,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "interface",
          "host": "RNS-FLOR-6730-MPLS-01",
          "interface": "100GE0/0/1"
        }
      ],
      "limitation": "Status operacional atual da interface; sem série histórica de status no catálogo de gráficos."
    },
    {
      "id": "264",
      "title": "GLORIA X CEASA",
      "section": "row48",
      "kind": "unavailable",
      "order": 14,
      "span": 12,
      "height": 4,
      "compatibility": "DEPENDENT",
      "limitation": "Host 'BHE-GLOR-6720-MPLS-01' não cadastrado no NetVision.",
      "unavailableReason": "Host 'BHE-GLOR-6720-MPLS-01' não cadastrado no NetVision."
    },
    {
      "id": "13",
      "title": "NE BGP",
      "section": "row48",
      "kind": "status",
      "order": 15,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "device",
          "host": "BHE-VTA-F1A-BGP-01"
        }
      ],
      "limitation": "Status atual do equipamento; disponibilidade SNMP/Zabbix sem métrica histórica."
    },
    {
      "id": "153",
      "title": "6370-RBN",
      "section": "row48",
      "kind": "status",
      "order": 16,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "device",
          "host": "RNS-FLOR-6730-MPLS-01"
        }
      ],
      "limitation": "Status atual do equipamento; disponibilidade SNMP/Zabbix sem métrica histórica."
    },
    {
      "id": "183",
      "title": "6730-SP4-EQUINIX",
      "section": "row48",
      "kind": "status",
      "order": 17,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "device",
          "host": "SPO-EQUINIX-6730-MPLS-01"
        }
      ],
      "limitation": "Status atual do equipamento; disponibilidade SNMP/Zabbix sem métrica histórica."
    },
    {
      "id": "115",
      "title": "SW 6720 Grandella - GLORIA",
      "section": "row48",
      "kind": "unavailable",
      "order": 18,
      "span": 12,
      "height": 4,
      "compatibility": "DEPENDENT",
      "limitation": "Host não cadastrado no NetVision (SNMP agent availability do Zabbix).",
      "unavailableReason": "Host não cadastrado no NetVision (SNMP agent availability do Zabbix)."
    },
    {
      "id": "116",
      "title": "SW 6730 Vista Alegre",
      "section": "row48",
      "kind": "status",
      "order": 19,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "device",
          "host": "BHE-VTA-6730-MPLS-01"
        }
      ],
      "limitation": "Status atual do equipamento; disponibilidade SNMP/Zabbix sem métrica histórica."
    },
    {
      "id": "117",
      "title": "SW 6730 Vista Alegre 02",
      "section": "row48",
      "kind": "status",
      "order": 20,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "device",
          "host": "BHE-VTA-6730-MPLS-02"
        }
      ],
      "limitation": "Status atual do equipamento; disponibilidade SNMP/Zabbix sem métrica histórica."
    },
    {
      "id": "5",
      "title": "CCR DMZ",
      "section": "row48",
      "kind": "unavailable",
      "order": 21,
      "span": 12,
      "height": 4,
      "compatibility": "DEPENDENT",
      "limitation": "Host não cadastrado no NetVision (SNMP agent availability do Zabbix).",
      "unavailableReason": "Host não cadastrado no NetVision (SNMP agent availability do Zabbix)."
    },
    {
      "id": "146",
      "title": "6370-IBIRITE",
      "section": "row48",
      "kind": "status",
      "order": 22,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "device",
          "host": "IIE-VSR-6730-MPLS-01"
        }
      ],
      "limitation": "Status atual do equipamento; disponibilidade SNMP/Zabbix sem métrica histórica."
    },
    {
      "id": "256",
      "title": "VTA X SABARA",
      "section": "row48",
      "kind": "status",
      "order": 23,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "interface",
          "host": "BHE-VTA-6730-MPLS-01",
          "interface": "100GE0/0/4"
        }
      ],
      "limitation": "Status operacional atual da interface; sem série histórica de status no catálogo de gráficos."
    },
    {
      "id": "257",
      "title": "GLORIA X VTA",
      "section": "row48",
      "kind": "status",
      "order": 24,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "interface",
          "host": "BHE-VTA-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/5"
        },
        {
          "kind": "interface",
          "host": "BHE-VTA-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/10"
        }
      ],
      "limitation": "Status operacional atual da interface; sem série histórica de status no catálogo de gráficos."
    },
    {
      "id": "75",
      "title": "CLIENTES NE",
      "section": "row48",
      "kind": "stat",
      "order": 25,
      "span": 12,
      "height": 5,
      "compatibility": "FULL",
      "pppoe": true,
      "queries": [
        {
          "refId": "A",
          "metric": "device.ppp.online",
          "kind": "device",
          "host": "BHE-VTA-NE40-BRAS-01",
          "legend": "Clientes PPPoE conectados"
        }
      ],
      "description": "Valor atual da coleta SNMP Huawei no BRAS; sem histórico (PPPoE history desabilitado)."
    }
  ],
  "pending": [
    {
      "id": "244",
      "title": "PROBLEMAS GERAIS",
      "section": "links",
      "kind": "unavailable",
      "order": 0,
      "span": 12,
      "height": 10,
      "compatibility": "DEPENDENT",
      "limitation": "Painel nativo de triggers Zabbix; NetVision não consulta triggers Zabbix (possui alarmes próprios, sem equivalência direta).",
      "unavailableReason": "Painel nativo de triggers Zabbix; NetVision não consulta triggers Zabbix (possui alarmes próprios, sem equivalência direta)."
    },
    {
      "id": "166",
      "title": "CDN GGC01",
      "section": "summary",
      "kind": "gauge",
      "order": 12,
      "span": 6,
      "height": 7,
      "compatibility": "PARTIAL",
      "limitation": "Interface mapeada sem amostras recentes no período.",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "NE8-IXBR",
          "interface": "Eth-Trunk1.4000"
        }
      ],
      "gauge": {
        "thresholds": [
          {
            "color": "blue"
          }
        ]
      }
    },
    {
      "id": "299",
      "title": "SEABORN BH ONDEMAND 100G",
      "section": "top",
      "kind": "timeseries",
      "order": 15,
      "span": 12,
      "height": 7,
      "compatibility": "PARTIAL",
      "limitation": "Série atual RX/TX exibida; comparação com 24h antes (timeShift) não suportada.",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-VTA-S6750-MPLS-01",
          "interface": "Eth-Trunk37"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "BHE-VTA-S6750-MPLS-01",
          "interface": "Eth-Trunk37"
        }
      ]
    },
    {
      "id": "297",
      "title": "SEABORN 100G",
      "section": "top",
      "kind": "timeseries",
      "order": 16,
      "span": 12,
      "height": 7,
      "compatibility": "PARTIAL",
      "limitation": "Série atual RX/TX exibida; comparação com 24h antes (timeShift) não suportada.",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.2593"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.2593"
            }
          ],
          "legend": "IP-SEABORN - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "BHE-VTA-F1A-BGP-01",
              "interface": "Eth-Trunk1.2593"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.2593"
            }
          ],
          "legend": "IP-SEABORN - UPLOAD"
        }
      ]
    },
    {
      "id": "81",
      "title": "NETFLIX",
      "section": "links",
      "kind": "timeseries",
      "order": 21,
      "span": 12,
      "height": 7,
      "compatibility": "PARTIAL",
      "limitation": "Série atual RX/TX exibida; comparação com 24h antes (timeShift) não suportada.",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "VTA-MX204-BGP-01",
          "interface": "ae0.4001"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "VTA-MX204-BGP-01",
          "interface": "ae0.4001"
        }
      ]
    },
    {
      "id": "148",
      "title": "NETFLIX-02",
      "section": "links",
      "kind": "timeseries",
      "order": 24,
      "span": 12,
      "height": 7,
      "compatibility": "PARTIAL",
      "limitation": "Série atual RX/TX exibida; comparação com 24h antes (timeShift) não suportada.",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4004"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4004"
            }
          ],
          "legend": "LS OCA-NETFLIX-02 - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4004"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4004"
            }
          ],
          "legend": "LS OCA-NETFLIX-02 - UPLOAD"
        }
      ]
    },
    {
      "id": "300",
      "title": "GGC 50GB",
      "section": "links",
      "kind": "timeseries",
      "order": 30,
      "span": 12,
      "height": 7,
      "compatibility": "PARTIAL",
      "limitation": "Série atual RX/TX exibida; comparação com 24h antes (timeShift) não suportada.",
      "aggregates": [
        {
          "refId": "A",
          "operation": "sum",
          "metric": "interface.traffic.rx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4010"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4010"
            }
          ],
          "legend": "LS GGC-50GB - DOWNLOAD"
        },
        {
          "refId": "B",
          "operation": "sum",
          "metric": "interface.traffic.tx_bps",
          "sources": [
            {
              "host": "NE8-IXBR",
              "interface": "Eth-Trunk1.4010"
            },
            {
              "host": "VTA-MX204-BGP-01",
              "interface": "ae0.4010"
            }
          ],
          "legend": "LS GGC-50GB - UPLOAD"
        }
      ]
    },
    {
      "id": "106",
      "title": "Ether-trunk 10 - 200G",
      "section": "links",
      "kind": "timeseries",
      "order": 33,
      "span": 12,
      "height": 7,
      "compatibility": "PARTIAL",
      "limitation": "Série atual RX/TX exibida; comparação com 24h antes (timeShift) não suportada.",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-VTA-S6750-MPLS-01",
          "interface": "Eth-Trunk1"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "BHE-VTA-S6750-MPLS-01",
          "interface": "Eth-Trunk1"
        }
      ]
    },
    {
      "id": "212",
      "title": "DNS--01",
      "section": "links",
      "kind": "unavailable",
      "order": 42,
      "span": 12,
      "height": 7,
      "compatibility": "DEPENDENT",
      "limitation": "Host 'DNS-RECURSIVO-01' não cadastrado no NetVision; métrica 'ICMP ping' inexistente.",
      "unavailableReason": "Host 'DNS-RECURSIVO-01' não cadastrado no NetVision; métrica 'ICMP ping' inexistente."
    },
    {
      "id": "26",
      "title": "Clientes NE40",
      "section": "links",
      "kind": "stat",
      "order": 43,
      "span": 12,
      "height": 7,
      "compatibility": "PARTIAL",
      "limitation": "Histórico PPPoE indisponível; exibindo apenas o valor atual da coleta SNMP.",
      "description": "Valor atual de clientes PPPoE conectados no BRAS; histórico indisponível (PPPOE_HISTORY_DISABLED).",
      "queries": [
        {
          "refId": "A",
          "metric": "device.ppp.online",
          "kind": "device",
          "host": "BHE-VTA-NE40-BRAS-01",
          "legend": "Clientes PPPoE conectados"
        }
      ]
    },
    {
      "id": "42",
      "title": "UNE CDN",
      "section": "links",
      "kind": "timeseries",
      "order": 45,
      "span": 12,
      "height": 7,
      "compatibility": "PARTIAL",
      "limitation": "Interface mapeada sem amostras recentes no período.",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "NE8-IXBR",
          "interface": "Eth-Trunk1.3048"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "NE8-IXBR",
          "interface": "Eth-Trunk1.3048"
        }
      ]
    },
    {
      "id": "221",
      "title": "UNE IP",
      "section": "links",
      "kind": "timeseries",
      "order": 46,
      "span": 12,
      "height": 7,
      "compatibility": "PARTIAL",
      "limitation": "Interface mapeada sem amostras recentes no período.",
      "queries": [
        {
          "refId": "A",
          "metric": "interface.traffic.rx_bps",
          "kind": "interface",
          "host": "BHE-VTA-F1A-BGP-01",
          "interface": "Eth-Trunk1.3501"
        },
        {
          "refId": "B",
          "metric": "interface.traffic.tx_bps",
          "kind": "interface",
          "host": "BHE-VTA-F1A-BGP-01",
          "interface": "Eth-Trunk1.3501"
        }
      ]
    },
    {
      "id": "246",
      "title": "CONFINADO + PTT AGLINK",
      "section": "links",
      "kind": "unavailable",
      "order": 71,
      "span": 12,
      "height": 8,
      "compatibility": "DEPENDENT",
      "limitation": "Item calculado Zabbix ('SomaAglinkConfinado'); não há item/métrica equivalente nem decomposição no painel para mapear sem inventar.",
      "unavailableReason": "Item calculado Zabbix ('SomaAglinkConfinado'); não há item/métrica equivalente nem decomposição no painel para mapear sem inventar."
    },
    {
      "id": "277",
      "title": "Soma Telmig",
      "section": "links",
      "kind": "unavailable",
      "order": 78,
      "span": 12,
      "height": 9,
      "compatibility": "DEPENDENT",
      "limitation": "Item calculado Zabbix ('SomaTelmig'); não há item/métrica equivalente nem decomposição no painel para mapear sem inventar.",
      "unavailableReason": "Item calculado Zabbix ('SomaTelmig'); não há item/métrica equivalente nem decomposição no painel para mapear sem inventar."
    },
    {
      "id": "275",
      "title": "Soma Total",
      "section": "row48",
      "kind": "unavailable",
      "order": 0,
      "span": 12,
      "height": 4,
      "compatibility": "DEPENDENT",
      "limitation": "Item calculado Zabbix 'SomaTotal' em BHE-VTA-F1A-BGP-01; não existe métrica equivalente no NetVision.",
      "unavailableReason": "Item calculado Zabbix 'SomaTotal' em BHE-VTA-F1A-BGP-01; não existe métrica equivalente no NetVision."
    },
    {
      "id": "255",
      "title": "ENERGIA IBIRTÉ",
      "section": "row48",
      "kind": "status",
      "order": 1,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "interface",
          "host": "IIE-VSR-6730-MPLS-01",
          "interface": "MEth0/0/1"
        }
      ],
      "limitation": "Status operacional atual da interface; sem série histórica de status no catálogo de gráficos."
    },
    {
      "id": "265",
      "title": "ENERGIA SANTA MARIA",
      "section": "row48",
      "kind": "unavailable",
      "order": 2,
      "span": 12,
      "height": 4,
      "compatibility": "DEPENDENT",
      "limitation": "Host 'ENERGIA POP SANTA MARIA' não cadastrado no NetVision; item Zabbix 'ICMP ping' não existe como métrica.",
      "unavailableReason": "Host 'ENERGIA POP SANTA MARIA' não cadastrado no NetVision; item Zabbix 'ICMP ping' não existe como métrica."
    },
    {
      "id": "251",
      "title": "ENERGIA ACAIACA",
      "section": "row48",
      "kind": "status",
      "order": 3,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "interface",
          "host": "BHE-LIKEE-6730-MPLS-01",
          "interface": "MEth0/0/1"
        }
      ],
      "limitation": "Status operacional atual da interface; sem série histórica de status no catálogo de gráficos."
    },
    {
      "id": "252",
      "title": "ENERGIA SABARA",
      "section": "row48",
      "kind": "status",
      "order": 4,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "interface",
          "host": "SBA-GEN-6730-MPLS-01",
          "interface": "MEth0/0/1"
        }
      ],
      "limitation": "Status operacional atual da interface; sem série histórica de status no catálogo de gráficos."
    },
    {
      "id": "253",
      "title": "ENERGIA VISTA ALEGRE",
      "section": "row48",
      "kind": "unavailable",
      "order": 5,
      "span": 12,
      "height": 4,
      "compatibility": "DEPENDENT",
      "limitation": "Host 'DMZ SERVIDORES E TELEFONIA' não cadastrado no NetVision; sem interface ether8(ENERGIA_VISTA_ALEGRE) mapeada.",
      "unavailableReason": "Host 'DMZ SERVIDORES E TELEFONIA' não cadastrado no NetVision; sem interface ether8(ENERGIA_VISTA_ALEGRE) mapeada."
    },
    {
      "id": "254",
      "title": "ENERGIA GLORIA",
      "section": "row48",
      "kind": "unavailable",
      "order": 6,
      "span": 12,
      "height": 4,
      "compatibility": "DEPENDENT",
      "limitation": "Host 'BHE-GLOR-6720-MPLS-01' não cadastrado no NetVision.",
      "unavailableReason": "Host 'BHE-GLOR-6720-MPLS-01' não cadastrado no NetVision."
    },
    {
      "id": "152",
      "title": "ENERGIA CEASA",
      "section": "row48",
      "kind": "status",
      "order": 7,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "interface",
          "host": "CEM-CEASA-6730-MPLS-01",
          "interface": "MEth0/0/1"
        }
      ],
      "limitation": "Status operacional atual da interface; sem série histórica de status no catálogo de gráficos."
    },
    {
      "id": "258",
      "title": "VTA X BIRITÉ",
      "section": "row48",
      "kind": "status",
      "order": 8,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "device",
          "host": "BHE-VTA-6730-MPLS-02"
        }
      ],
      "limitation": "Host existe sem interfaces cadastradas; exibindo apenas o status do equipamento."
    },
    {
      "id": "259",
      "title": "VTA X LIKEE",
      "section": "row48",
      "kind": "status",
      "order": 9,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "device",
          "host": "BHE-VTA-6730-MPLS-02"
        }
      ],
      "limitation": "Host existe sem interfaces cadastradas; exibindo apenas o status do equipamento."
    },
    {
      "id": "263",
      "title": "LIKKE X SABARÁ",
      "section": "row48",
      "kind": "status",
      "order": 10,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "interface",
          "host": "BHE-LIKEE-6730-MPLS-01",
          "interface": "100GE0/0/3"
        }
      ],
      "limitation": "Status operacional atual da interface; sem série histórica de status no catálogo de gráficos."
    },
    {
      "id": "260",
      "title": "CEASA X VTA",
      "section": "row48",
      "kind": "status",
      "order": 11,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "interface",
          "host": "CEM-CEASA-6730-MPLS-01",
          "interface": "100GE0/0/1"
        }
      ],
      "limitation": "Status operacional atual da interface; sem série histórica de status no catálogo de gráficos."
    },
    {
      "id": "261",
      "title": "CEASA X NEVES",
      "section": "row48",
      "kind": "status",
      "order": 12,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "interface",
          "host": "CEM-CEASA-6730-MPLS-01",
          "interface": "100GE0/0/3"
        }
      ],
      "limitation": "Status operacional atual da interface; sem série histórica de status no catálogo de gráficos."
    },
    {
      "id": "262",
      "title": "NEVES X IBIRITÉ",
      "section": "row48",
      "kind": "status",
      "order": 13,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "interface",
          "host": "RNS-FLOR-6730-MPLS-01",
          "interface": "100GE0/0/1"
        }
      ],
      "limitation": "Status operacional atual da interface; sem série histórica de status no catálogo de gráficos."
    },
    {
      "id": "264",
      "title": "GLORIA X CEASA",
      "section": "row48",
      "kind": "unavailable",
      "order": 14,
      "span": 12,
      "height": 4,
      "compatibility": "DEPENDENT",
      "limitation": "Host 'BHE-GLOR-6720-MPLS-01' não cadastrado no NetVision.",
      "unavailableReason": "Host 'BHE-GLOR-6720-MPLS-01' não cadastrado no NetVision."
    },
    {
      "id": "13",
      "title": "NE BGP",
      "section": "row48",
      "kind": "status",
      "order": 15,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "device",
          "host": "BHE-VTA-F1A-BGP-01"
        }
      ],
      "limitation": "Status atual do equipamento; disponibilidade SNMP/Zabbix sem métrica histórica."
    },
    {
      "id": "153",
      "title": "6370-RBN",
      "section": "row48",
      "kind": "status",
      "order": 16,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "device",
          "host": "RNS-FLOR-6730-MPLS-01"
        }
      ],
      "limitation": "Status atual do equipamento; disponibilidade SNMP/Zabbix sem métrica histórica."
    },
    {
      "id": "183",
      "title": "6730-SP4-EQUINIX",
      "section": "row48",
      "kind": "status",
      "order": 17,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "device",
          "host": "SPO-EQUINIX-6730-MPLS-01"
        }
      ],
      "limitation": "Status atual do equipamento; disponibilidade SNMP/Zabbix sem métrica histórica."
    },
    {
      "id": "115",
      "title": "SW 6720 Grandella - GLORIA",
      "section": "row48",
      "kind": "unavailable",
      "order": 18,
      "span": 12,
      "height": 4,
      "compatibility": "DEPENDENT",
      "limitation": "Host não cadastrado no NetVision (SNMP agent availability do Zabbix).",
      "unavailableReason": "Host não cadastrado no NetVision (SNMP agent availability do Zabbix)."
    },
    {
      "id": "116",
      "title": "SW 6730 Vista Alegre",
      "section": "row48",
      "kind": "status",
      "order": 19,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "device",
          "host": "BHE-VTA-6730-MPLS-01"
        }
      ],
      "limitation": "Status atual do equipamento; disponibilidade SNMP/Zabbix sem métrica histórica."
    },
    {
      "id": "117",
      "title": "SW 6730 Vista Alegre 02",
      "section": "row48",
      "kind": "status",
      "order": 20,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "device",
          "host": "BHE-VTA-6730-MPLS-02"
        }
      ],
      "limitation": "Status atual do equipamento; disponibilidade SNMP/Zabbix sem métrica histórica."
    },
    {
      "id": "5",
      "title": "CCR DMZ",
      "section": "row48",
      "kind": "unavailable",
      "order": 21,
      "span": 12,
      "height": 4,
      "compatibility": "DEPENDENT",
      "limitation": "Host não cadastrado no NetVision (SNMP agent availability do Zabbix).",
      "unavailableReason": "Host não cadastrado no NetVision (SNMP agent availability do Zabbix)."
    },
    {
      "id": "146",
      "title": "6370-IBIRITE",
      "section": "row48",
      "kind": "status",
      "order": 22,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "device",
          "host": "IIE-VSR-6730-MPLS-01"
        }
      ],
      "limitation": "Status atual do equipamento; disponibilidade SNMP/Zabbix sem métrica histórica."
    },
    {
      "id": "256",
      "title": "VTA X SABARA",
      "section": "row48",
      "kind": "status",
      "order": 23,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "interface",
          "host": "BHE-VTA-6730-MPLS-01",
          "interface": "100GE0/0/4"
        }
      ],
      "limitation": "Status operacional atual da interface; sem série histórica de status no catálogo de gráficos."
    },
    {
      "id": "257",
      "title": "GLORIA X VTA",
      "section": "row48",
      "kind": "status",
      "order": 24,
      "span": 12,
      "height": 4,
      "compatibility": "PARTIAL",
      "statusTargets": [
        {
          "kind": "interface",
          "host": "BHE-VTA-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/5"
        },
        {
          "kind": "interface",
          "host": "BHE-VTA-6730-MPLS-01",
          "interface": "XGigabitEthernet0/0/10"
        }
      ],
      "limitation": "Status operacional atual da interface; sem série histórica de status no catálogo de gráficos."
    }
  ]
};
