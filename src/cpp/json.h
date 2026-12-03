/* =====================================================================
 * 极简 JSON 序列化工具（只输出、不解析，避免引入第三方依赖）
 * ===================================================================== */
#pragma once

#include <cmath>
#include <cstdio>
#include <string>

namespace cbus {

/** JSON 字符串转义（按 UTF-8 字节透传中文） */
inline std::string jsonEscape(const std::string& s) {
  std::string out;
  out.reserve(s.size() + 8);
  for (unsigned char c : s) {
    switch (c) {
      case '"':
        out += "\\\"";
        break;
      case '\\':
        out += "\\\\";
        break;
      case '\b':
        out += "\\b";
        break;
      case '\f':
        out += "\\f";
        break;
      case '\n':
        out += "\\n";
        break;
      case '\r':
        out += "\\r";
        break;
      case '\t':
        out += "\\t";
        break;
      default:
        if (c < 0x20) {
          char b[8];
          std::snprintf(b, sizeof(b), "\\u%04x", static_cast<unsigned>(c));
          out += b;
        } else {
          out += static_cast<char>(c);
        }
    }
  }
  return out;
}

inline std::string jstr(const std::string& s) { return "\"" + jsonEscape(s) + "\""; }

inline std::string jnum(double v) {
  if (!std::isfinite(v)) return "null";
  char b[48];
  std::snprintf(b, sizeof(b), "%.12g", v);
  return b;
}

inline std::string jint(long v) {
  char b[32];
  std::snprintf(b, sizeof(b), "%ld", v);
  return b;
}

inline std::string jint(int v) {
  char b[32];
  std::snprintf(b, sizeof(b), "%d", v);
  return b;
}

inline std::string jbool(bool v) { return v ? "true" : "false"; }

}  // namespace cbus
