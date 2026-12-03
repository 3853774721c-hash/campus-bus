/* =====================================================================
 * 极简 JSON 解析器（递归下降，只服务数据文件加载，不引入第三方依赖）
 * ---------------------------------------------------------------
 * 支持：对象 / 数组 / 字符串（含 \" \\ \/ \\b \\f \\n \\r \\t \\uXXXX）/ 数字 / true / false / null
 * 中文按 UTF-8 字节原样透传；数字统一用 double 存储。
 * ===================================================================== */
#pragma once

#include <cctype>
#include <cstdlib>
#include <string>
#include <utility>
#include <vector>
#include <unordered_map>

namespace cbus {

struct JsonValue {
  enum Kind { Null, Bool, Num, Str, Arr, Obj };
  Kind kind = Null;
  bool bval = false;
  double num = 0;
  std::string str;
  std::vector<JsonValue> arr;
  std::unordered_map<std::string, JsonValue> obj;

  bool isNull() const { return kind == Null; }
  bool isObj() const { return kind == Obj; }
  bool isArr() const { return kind == Arr; }
  bool isStr() const { return kind == Str; }
  bool isNum() const { return kind == Num; }
  bool isBool() const { return kind == Bool; }

  const JsonValue* find(const std::string& key) const {
    if (kind != Obj) return nullptr;
    auto it = obj.find(key);
    return it == obj.end() ? nullptr : &it->second;
  }
  double numOr(double d) const { return kind == Num ? num : d; }
  std::string strOr(const std::string& d) const { return kind == Str ? str : d; }
  bool boolOr(bool d) const { return kind == Bool ? bval : d; }
};

class JsonParser {
 public:
  explicit JsonParser(const std::string& text) : s_(text) {}

  bool parse(JsonValue& out, std::string& err) {
    skipWs();
    if (!parseValue(out, 0)) {
      err = err_;
      return false;
    }
    skipWs();
    if (pos_ != s_.size()) {
      err = "JSON 末尾存在多余字符（位置 " + std::to_string(pos_) + "）";
      return false;
    }
    return true;
  }

 private:
  const std::string& s_;
  std::size_t pos_ = 0;
  std::string err_;

  bool fail(const std::string& m) {
    if (err_.empty()) err_ = m + "（位置 " + std::to_string(pos_) + "）";
    return false;
  }
  void skipWs() {
    while (pos_ < s_.size()) {
      const char c = s_[pos_];
      if (c == ' ' || c == '\t' || c == '\n' || c == '\r') {
        ++pos_;
      } else if (c == '/' && pos_ + 1 < s_.size() && s_[pos_ + 1] == '/') {
        pos_ += 2;
        while (pos_ < s_.size() && s_[pos_] != '\n') ++pos_;
      } else if (c == '/' && pos_ + 1 < s_.size() && s_[pos_ + 1] == '*') {
        pos_ += 2;
        while (pos_ + 1 < s_.size() && !(s_[pos_] == '*' && s_[pos_ + 1] == '/')) ++pos_;
        pos_ = (pos_ + 1 < s_.size()) ? pos_ + 2 : s_.size();
      } else {
        break;
      }
    }
  }

  bool parseValue(JsonValue& v, int depth) {
    if (depth > 64) return fail("JSON 嵌套过深");
    skipWs();
    if (pos_ >= s_.size()) return fail("JSON 意外结束");
    const char c = s_[pos_];
    if (c == '{') return parseObj(v, depth);
    if (c == '[') return parseArr(v, depth);
    if (c == '"') {
      v.kind = JsonValue::Str;
      return parseString(v.str);
    }
    if (c == 't' || c == 'f') {
      const std::string lit = (c == 't') ? "true" : "false";
      if (s_.compare(pos_, lit.size(), lit) != 0) return fail("非法字面量");
      pos_ += lit.size();
      v.kind = JsonValue::Bool;
      v.bval = (c == 't');
      return true;
    }
    if (c == 'n') {
      if (s_.compare(pos_, 4, "null") != 0) return fail("非法字面量");
      pos_ += 4;
      v.kind = JsonValue::Null;
      return true;
    }
    return parseNumber(v);
  }

  bool parseObj(JsonValue& v, int depth) {
    v.kind = JsonValue::Obj;
    ++pos_;  // '{'
    skipWs();
    if (pos_ < s_.size() && s_[pos_] == '}') {
      ++pos_;
      return true;
    }
    while (true) {
      skipWs();
      if (pos_ >= s_.size() || s_[pos_] != '"') return fail("对象键必须是字符串");
      std::string key;
      if (!parseString(key)) return false;
      skipWs();
      if (pos_ >= s_.size() || s_[pos_] != ':') return fail("对象缺少冒号");
      ++pos_;
      JsonValue child;
      if (!parseValue(child, depth + 1)) return false;
      v.obj[key] = std::move(child);
      skipWs();
      if (pos_ >= s_.size()) return fail("对象未闭合");
      if (s_[pos_] == ',') {
        ++pos_;
        continue;
      }
      if (s_[pos_] == '}') {
        ++pos_;
        return true;
      }
      return fail("对象分隔符错误");
    }
  }

  bool parseArr(JsonValue& v, int depth) {
    v.kind = JsonValue::Arr;
    ++pos_;  // '['
    skipWs();
    if (pos_ < s_.size() && s_[pos_] == ']') {
      ++pos_;
      return true;
    }
    while (true) {
      JsonValue child;
      if (!parseValue(child, depth + 1)) return false;
      v.arr.push_back(std::move(child));
      skipWs();
      if (pos_ >= s_.size()) return fail("数组未闭合");
      if (s_[pos_] == ',') {
        ++pos_;
        continue;
      }
      if (s_[pos_] == ']') {
        ++pos_;
        return true;
      }
      return fail("数组分隔符错误");
    }
  }

  bool parseString(std::string& out) {
    ++pos_;  // 开头的引号
    out.clear();
    while (pos_ < s_.size()) {
      const char c = s_[pos_++];
      if (c == '"') return true;
      if (c == '\\') {
        if (pos_ >= s_.size()) return fail("字符串转义不完整");
        const char e = s_[pos_++];
        switch (e) {
          case '"': out += '"'; break;
          case '\\': out += '\\'; break;
          case '/': out += '/'; break;
          case 'b': out += '\b'; break;
          case 'f': out += '\f'; break;
          case 'n': out += '\n'; break;
          case 'r': out += '\r'; break;
          case 't': out += '\t'; break;
          case 'u': {
            if (pos_ + 4 > s_.size()) return fail("\\u 转义不完整");
            const unsigned cp = static_cast<unsigned>(std::strtoul(s_.substr(pos_, 4).c_str(), nullptr, 16));
            pos_ += 4;
            appendUtf8(out, cp);
            break;
          }
          default: return fail("不支持的字符串转义");
        }
      } else {
        out += c;
      }
    }
    return fail("字符串未闭合");
  }

  static void appendUtf8(std::string& out, unsigned cp) {
    if (cp < 0x80) {
      out += static_cast<char>(cp);
    } else if (cp < 0x800) {
      out += static_cast<char>(0xC0 | (cp >> 6));
      out += static_cast<char>(0x80 | (cp & 0x3F));
    } else if (cp < 0x10000) {
      out += static_cast<char>(0xE0 | (cp >> 12));
      out += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
      out += static_cast<char>(0x80 | (cp & 0x3F));
    } else {
      out += static_cast<char>(0xF0 | (cp >> 18));
      out += static_cast<char>(0x80 | ((cp >> 12) & 0x3F));
      out += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
      out += static_cast<char>(0x80 | (cp & 0x3F));
    }
  }

  bool parseNumber(JsonValue& v) {
    const std::size_t start = pos_;
    if (pos_ < s_.size() && (s_[pos_] == '-' || s_[pos_] == '+')) ++pos_;
    bool any = false;
    while (pos_ < s_.size() && std::isdigit(static_cast<unsigned char>(s_[pos_]))) {
      ++pos_;
      any = true;
    }
    if (pos_ < s_.size() && s_[pos_] == '.') {
      ++pos_;
      while (pos_ < s_.size() && std::isdigit(static_cast<unsigned char>(s_[pos_]))) {
        ++pos_;
        any = true;
      }
    }
    if (any && pos_ < s_.size() && (s_[pos_] == 'e' || s_[pos_] == 'E')) {
      ++pos_;
      if (pos_ < s_.size() && (s_[pos_] == '-' || s_[pos_] == '+')) ++pos_;
      while (pos_ < s_.size() && std::isdigit(static_cast<unsigned char>(s_[pos_]))) ++pos_;
    }
    if (!any) return fail("非法数字");
    v.kind = JsonValue::Num;
    v.num = std::strtod(s_.substr(start, pos_ - start).c_str(), nullptr);
    return true;
  }
};

}  // namespace cbus
