#include "cjson_strict.h"

#include <CommonCrypto/CommonDigest.h>
#include <ctype.h>
#include <errno.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

void sha256_hex(const void *data, size_t len, char out_hex[65]) {
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(data, (CC_LONG)len, digest);
    static const char *hex = "0123456789abcdef";
    for (int i = 0; i < CC_SHA256_DIGEST_LENGTH; i++) {
        out_hex[i * 2] = hex[(digest[i] >> 4) & 0xF];
        out_hex[i * 2 + 1] = hex[digest[i] & 0xF];
    }
    out_hex[64] = '\0';
}

void sb_init(strbuf_t *sb) {
    sb->cap = 1024;
    sb->len = 0;
    sb->data = (char *)malloc(sb->cap);
    if (sb->data) sb->data[0] = '\0';
}

void sb_free(strbuf_t *sb) {
    free(sb->data);
    sb->data = NULL;
    sb->len = sb->cap = 0;
}

#define SB_MAX_CAP (32U * 1024U * 1024U)

static int sb_reserve(strbuf_t *sb, size_t add) {
    if (!sb->data) return -1;
    if (add > SB_MAX_CAP || sb->len > SB_MAX_CAP - add - 1) {
        free(sb->data);
        sb->data = NULL;
        sb->len = sb->cap = 0;
        return -1;
    }
    size_t need = sb->len + add + 1;
    if (need <= sb->cap) return 0;
    size_t ncap = sb->cap ? sb->cap : 1024;
    while (ncap < need) {
        if (ncap > SB_MAX_CAP / 2) { ncap = SB_MAX_CAP; break; }
        ncap *= 2;
    }
    if (ncap < need) {
        free(sb->data);
        sb->data = NULL;
        sb->len = sb->cap = 0;
        return -1;
    }
    char *p = (char *)realloc(sb->data, ncap);
    if (!p) {
        free(sb->data);
        sb->data = NULL;
        sb->len = sb->cap = 0;
        return -1;
    }
    sb->data = p;
    sb->cap = ncap;
    return 0;
}

void sb_append_n(strbuf_t *sb, const char *s, size_t n) {
    if (!sb->data || !s || n == 0) return;
    if (sb_reserve(sb, n) != 0 || !sb->data) return;
    memcpy(sb->data + sb->len, s, n);
    sb->len += n;
    sb->data[sb->len] = '\0';
}

void sb_append(strbuf_t *sb, const char *s) {
    if (s) sb_append_n(sb, s, strlen(s));
}

void sb_appendf(strbuf_t *sb, const char *fmt, ...) {
    char tmp[1024];
    va_list ap;
    va_start(ap, fmt);
    int n = vsnprintf(tmp, sizeof(tmp), fmt, ap);
    va_end(ap);
    if (n > 0) {
        if ((size_t)n < sizeof(tmp)) {
            sb_append_n(sb, tmp, (size_t)n);
        } else {
            char *dyn = (char *)malloc((size_t)n + 1);
            if (dyn) {
                va_start(ap, fmt);
                vsnprintf(dyn, (size_t)n + 1, fmt, ap);
                va_end(ap);
                sb_append_n(sb, dyn, (size_t)n);
                free(dyn);
            }
        }
    }
}

static jval_t *jalloc(jtype_t t) {
    jval_t *v = (jval_t *)calloc(1, sizeof(jval_t));
    if (v) v->type = t;
    return v;
}

jval_t *jnew_null(void) { return jalloc(J_NULL); }
jval_t *jnew_bool(int b) { jval_t *v = jalloc(J_BOOL); if (v) v->bool_v = b ? 1 : 0; return v; }
jval_t *jnew_int(int64_t n) { jval_t *v = jalloc(J_INT); if (v) v->int_v = n; return v; }
jval_t *jnew_str(const char *s) {
    jval_t *v = jalloc(J_STR);
    if (!v) return NULL;
    v->str_v = strdup(s ? s : "");
    if (!v->str_v) { free(v); return NULL; }
    return v;
}
jval_t *jnew_arr(void) { return jalloc(J_ARR); }
jval_t *jnew_obj(void) { return jalloc(J_OBJ); }

void jfree(jval_t *v) {
    if (!v) return;
    if (v->type == J_STR) {
        free(v->str_v);
    } else if (v->type == J_ARR) {
        for (size_t i = 0; i < v->arr.len; i++) jfree(v->arr.items[i]);
        free(v->arr.items);
    } else if (v->type == J_OBJ) {
        for (size_t i = 0; i < v->obj.len; i++) {
            free(v->obj.entries[i].key);
            jfree(v->obj.entries[i].val);
        }
        free(v->obj.entries);
    }
    free(v);
}

int jarr_push(jval_t *arr, jval_t *item) {
    if (!arr || arr->type != J_ARR || !item) return -1;
    if (arr->arr.len == arr->arr.cap) {
        size_t ncap = arr->arr.cap ? arr->arr.cap * 2 : 8;
        jval_t **ni = (jval_t **)realloc(arr->arr.items, ncap * sizeof(jval_t *));
        if (!ni) return -1;
        arr->arr.items = ni;
        arr->arr.cap = ncap;
    }
    arr->arr.items[arr->arr.len++] = item;
    return 0;
}

int jobj_put(jval_t *obj, const char *key, jval_t *val) {
    if (!obj || obj->type != J_OBJ || !key || !val) return -1;
    for (size_t i = 0; i < obj->obj.len; i++) {
        if (strcmp(obj->obj.entries[i].key, key) == 0) return -2; // duplicate
    }
    if (obj->obj.len == obj->obj.cap) {
        size_t ncap = obj->obj.cap ? obj->obj.cap * 2 : 8;
        jkv_t *ne = (jkv_t *)realloc(obj->obj.entries, ncap * sizeof(jkv_t));
        if (!ne) return -1;
        obj->obj.entries = ne;
        obj->obj.cap = ncap;
    }
    obj->obj.entries[obj->obj.len].key = strdup(key);
    obj->obj.entries[obj->obj.len].val = val;
    obj->obj.len++;
    return 0;
}

jval_t *jobj_get(const jval_t *obj, const char *key) {
    if (!obj || obj->type != J_OBJ || !key) return NULL;
    for (size_t i = 0; i < obj->obj.len; i++) {
        if (strcmp(obj->obj.entries[i].key, key) == 0) return obj->obj.entries[i].val;
    }
    return NULL;
}

const char *jobj_str(const jval_t *obj, const char *key, const char *def_val) {
    jval_t *v = jobj_get(obj, key);
    return (v && v->type == J_STR && v->str_v) ? v->str_v : def_val;
}

int64_t jobj_int(const jval_t *obj, const char *key, int64_t def_val) {
    jval_t *v = jobj_get(obj, key);
    return (v && v->type == J_INT) ? v->int_v : def_val;
}

int jobj_bool(const jval_t *obj, const char *key, int def_val) {
    jval_t *v = jobj_get(obj, key);
    return (v && v->type == J_BOOL) ? v->bool_v : def_val;
}

jval_t *jclone(const jval_t *v) {
    if (!v) return NULL;
    if (v->type == J_NULL) return jnew_null();
    if (v->type == J_BOOL) return jnew_bool(v->bool_v);
    if (v->type == J_INT) return jnew_int(v->int_v);
    if (v->type == J_STR) return jnew_str(v->str_v);
    if (v->type == J_ARR) {
        jval_t *a = jnew_arr();
        for (size_t i = 0; i < v->arr.len; i++) jarr_push(a, jclone(v->arr.items[i]));
        return a;
    }
    jval_t *o = jnew_obj();
    for (size_t i = 0; i < v->obj.len; i++) {
        jobj_put(o, v->obj.entries[i].key, jclone(v->obj.entries[i].val));
    }
    return o;
}

typedef struct {
    const char *s;
    size_t len;
    size_t pos;
    int max_depth;
    char *err;
    size_t err_cap;
} jparser_t;

static void jerr(jparser_t *p, const char *code, const char *detail) {
    if (p->err && p->err_cap > 0 && p->err[0] == '\0') {
        snprintf(p->err, p->err_cap, "[ERR_STAGE=JSON_PARSE][ERR_CODE=%s] %s at byte %zu", code, detail, p->pos);
    }
}

static void skip_ws(jparser_t *p) {
    while (p->pos < p->len) {
        char c = p->s[p->pos];
        if (c == ' ' || c == '\t' || c == '\r' || c == '\n') p->pos++;
        else break;
    }
}

static int hex_val(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return 10 + (c - 'a');
    if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
    return -1;
}

static void encode_utf8(strbuf_t *sb, uint32_t cp) {
    char b[4];
    if (cp <= 0x7F) {
        b[0] = (char)cp;
        sb_append_n(sb, b, 1);
    } else if (cp <= 0x7FF) {
        b[0] = (char)(0xC0 | (cp >> 6));
        b[1] = (char)(0x80 | (cp & 0x3F));
        sb_append_n(sb, b, 2);
    } else if (cp <= 0xFFFF) {
        b[0] = (char)(0xE0 | (cp >> 12));
        b[1] = (char)(0x80 | ((cp >> 6) & 0x3F));
        b[2] = (char)(0x80 | (cp & 0x3F));
        sb_append_n(sb, b, 3);
    } else {
        b[0] = (char)(0xF0 | (cp >> 18));
        b[1] = (char)(0x80 | ((cp >> 12) & 0x3F));
        b[2] = (char)(0x80 | ((cp >> 6) & 0x3F));
        b[3] = (char)(0x80 | (cp & 0x3F));
        sb_append_n(sb, b, 4);
    }
}

static char *parse_raw_string(jparser_t *p) {
    if (p->pos >= p->len || p->s[p->pos] != '"') {
        jerr(p, "SYNTAX_ERROR", "expected quote");
        return NULL;
    }
    p->pos++;
    strbuf_t sb;
    sb_init(&sb);
    while (p->pos < p->len) {
        unsigned char c = (unsigned char)p->s[p->pos++];
        if (c == '"') return sb.data;
        if (c < 0x20) {
            sb_free(&sb);
            jerr(p, "SYNTAX_ERROR", "unescaped control char");
            return NULL;
        }
        if (c != '\\') {
            char ch = (char)c;
            sb_append_n(&sb, &ch, 1);
            continue;
        }
        if (p->pos >= p->len) break;
        char esc = p->s[p->pos++];
        switch (esc) {
            case '"': sb_append_n(&sb, "\"", 1); break;
            case '\\': sb_append_n(&sb, "\\", 1); break;
            case '/': sb_append_n(&sb, "/", 1); break;
            case 'b': sb_append_n(&sb, "\b", 1); break;
            case 'f': sb_append_n(&sb, "\f", 1); break;
            case 'n': sb_append_n(&sb, "\n", 1); break;
            case 'r': sb_append_n(&sb, "\r", 1); break;
            case 't': sb_append_n(&sb, "\t", 1); break;
            case 'u': {
                if (p->pos + 4 > p->len) { sb_free(&sb); jerr(p, "SYNTAX_ERROR", "bad unicode escape"); return NULL; }
                uint32_t u = 0;
                for (int k = 0; k < 4; k++) {
                    int hv = hex_val(p->s[p->pos++]);
                    if (hv < 0) { sb_free(&sb); jerr(p, "SYNTAX_ERROR", "bad hex in unicode escape"); return NULL; }
                    u = (u << 4) | (uint32_t)hv;
                }
                if (u >= 0xD800 && u <= 0xDBFF && p->pos + 6 <= p->len && p->s[p->pos] == '\\' && p->s[p->pos + 1] == 'u') {
                    p->pos += 2;
                    uint32_t u2 = 0;
                    for (int k = 0; k < 4; k++) {
                        int hv = hex_val(p->s[p->pos++]);
                        if (hv < 0) { sb_free(&sb); jerr(p, "SYNTAX_ERROR", "bad surrogate hex"); return NULL; }
                        u2 = (u2 << 4) | (uint32_t)hv;
                    }
                    if (u2 >= 0xDC00 && u2 <= 0xDFFF) {
                        u = 0x10000 + (((u - 0xD800) << 10) | (u2 - 0xDC00));
                    }
                }
                if (u == 0) { sb_free(&sb); jerr(p, "SYNTAX_ERROR", "null byte forbidden"); return NULL; }
                encode_utf8(&sb, u);
                break;
            }
            default:
                sb_free(&sb);
                jerr(p, "SYNTAX_ERROR", "unknown escape");
                return NULL;
        }
    }
    sb_free(&sb);
    jerr(p, "SYNTAX_ERROR", "unterminated string");
    return NULL;
}

static jval_t *parse_val(jparser_t *p, int depth);

static jval_t *parse_arr(jparser_t *p, int depth) {
    p->pos++; // '['
    jval_t *arr = jnew_arr();
    skip_ws(p);
    if (p->pos < p->len && p->s[p->pos] == ']') {
        p->pos++;
        return arr;
    }
    while (p->pos < p->len) {
        jval_t *item = parse_val(p, depth);
        if (!item) { jfree(arr); return NULL; }
        jarr_push(arr, item);
        skip_ws(p);
        if (p->pos < p->len && p->s[p->pos] == ',') { p->pos++; continue; }
        if (p->pos < p->len && p->s[p->pos] == ']') { p->pos++; return arr; }
        jfree(arr);
        jerr(p, "SYNTAX_ERROR", "expected , or ]");
        return NULL;
    }
    jfree(arr);
    jerr(p, "SYNTAX_ERROR", "unterminated array");
    return NULL;
}

static jval_t *parse_obj(jparser_t *p, int depth) {
    p->pos++; // '{'
    jval_t *obj = jnew_obj();
    skip_ws(p);
    if (p->pos < p->len && p->s[p->pos] == '}') {
        p->pos++;
        return obj;
    }
    while (p->pos < p->len) {
        skip_ws(p);
        char *key = parse_raw_string(p);
        if (!key) { jfree(obj); return NULL; }
        skip_ws(p);
        if (p->pos >= p->len || p->s[p->pos] != ':') {
            free(key); jfree(obj); jerr(p, "SYNTAX_ERROR", "expected :"); return NULL;
        }
        p->pos++;
        jval_t *val = parse_val(p, depth);
        if (!val) { free(key); jfree(obj); return NULL; }
        int rc = jobj_put(obj, key, val);
        if (rc == -2) {
            jerr(p, "DUPLICATE_KEY", key);
            free(key); jfree(val); jfree(obj);
            return NULL;
        }
        free(key);
        skip_ws(p);
        if (p->pos < p->len && p->s[p->pos] == ',') { p->pos++; continue; }
        if (p->pos < p->len && p->s[p->pos] == '}') { p->pos++; return obj; }
        jfree(obj);
        jerr(p, "SYNTAX_ERROR", "expected , or }");
        return NULL;
    }
    jfree(obj);
    jerr(p, "SYNTAX_ERROR", "unterminated object");
    return NULL;
}

static jval_t *parse_val(jparser_t *p, int depth) {
    if (depth > p->max_depth) {
        jerr(p, "MAX_DEPTH_EXCEEDED", "JSON nesting depth exceeded");
        return NULL;
    }
    skip_ws(p);
    if (p->pos >= p->len) {
        jerr(p, "SYNTAX_ERROR", "unexpected EOF");
        return NULL;
    }
    char c = p->s[p->pos];
    if (c == '{') return parse_obj(p, depth + 1);
    if (c == '[') return parse_arr(p, depth + 1);
    if (c == '"') {
        char *s = parse_raw_string(p);
        if (!s) return NULL;
        jval_t *v = jalloc(J_STR);
        v->str_v = s;
        return v;
    }
    if (c == 't' && p->pos + 4 <= p->len && memcmp(p->s + p->pos, "true", 4) == 0) {
        p->pos += 4;
        return jnew_bool(1);
    }
    if (c == 'f' && p->pos + 5 <= p->len && memcmp(p->s + p->pos, "false", 5) == 0) {
        p->pos += 5;
        return jnew_bool(0);
    }
    if (c == 'n' && p->pos + 4 <= p->len && memcmp(p->s + p->pos, "null", 4) == 0) {
        p->pos += 4;
        return jnew_null();
    }
    if (c == '-' || (c >= '0' && c <= '9')) {
        size_t start = p->pos;
        if (p->s[p->pos] == '-') p->pos++;
        if (p->pos >= p->len || !isdigit((unsigned char)p->s[p->pos])) {
            jerr(p, "SYNTAX_ERROR", "invalid number"); return NULL;
        }
        while (p->pos < p->len && isdigit((unsigned char)p->s[p->pos])) p->pos++;
        if (p->pos < p->len && (p->s[p->pos] == '.' || p->s[p->pos] == 'e' || p->s[p->pos] == 'E')) {
            jerr(p, "FLOAT_FORBIDDEN", "floating point numbers not permitted in config");
            return NULL;
        }
        char num_s[32];
        size_t nlen = p->pos - start;
        if (nlen >= sizeof(num_s)) { jerr(p, "SYNTAX_ERROR", "integer overflow"); return NULL; }
        memcpy(num_s, p->s + start, nlen);
        num_s[nlen] = '\0';
        errno = 0;
        long long val = strtoll(num_s, NULL, 10);
        if (errno != 0) { jerr(p, "SYNTAX_ERROR", "integer range"); return NULL; }
        return jnew_int((int64_t)val);
    }
    jerr(p, "SYNTAX_ERROR", "unexpected token");
    return NULL;
}

jval_t *jparse_strict(const char *src, size_t src_len, int max_depth, char *err_buf, size_t err_cap) {
    if (err_buf && err_cap > 0) err_buf[0] = '\0';
    if (!src || src_len == 0) {
        if (err_buf && err_cap > 0) snprintf(err_buf, err_cap, "[ERR_STAGE=JSON_PARSE][ERR_CODE=EMPTY_INPUT] empty");
        return NULL;
    }
    jparser_t p = { src, src_len, 0, max_depth, err_buf, err_cap };
    jval_t *root = parse_val(&p, 0);
    if (!root) return NULL;
    skip_ws(&p);
    if (p.pos != p.len) {
        jfree(root);
        jerr(&p, "TRAILING_BYTES", "trailing bytes after JSON root");
        return NULL;
    }
    return root;
}

static void escape_json_str(strbuf_t *sb, const char *s) {
    sb_append_n(sb, "\"", 1);
    for (const unsigned char *p = (const unsigned char *)s; p && *p; p++) {
        switch (*p) {
            case '"': sb_append(sb, "\\\""); break;
            case '\\': sb_append(sb, "\\\\"); break;
            case '\b': sb_append(sb, "\\b"); break;
            case '\f': sb_append(sb, "\\f"); break;
            case '\n': sb_append(sb, "\\n"); break;
            case '\r': sb_append(sb, "\\r"); break;
            case '\t': sb_append(sb, "\\t"); break;
            default:
                if (*p < 0x20) sb_appendf(sb, "\\u%04x", (unsigned int)*p);
                else sb_append_n(sb, (const char *)p, 1);
        }
    }
    sb_append_n(sb, "\"", 1);
}

static void stringify_rec(strbuf_t *sb, const jval_t *v, int pretty, int indent) {
    if (!v || v->type == J_NULL) { sb_append(sb, "null"); return; }
    if (v->type == J_BOOL) { sb_append(sb, v->bool_v ? "true" : "false"); return; }
    if (v->type == J_INT) { sb_appendf(sb, "%lld", (long long)v->int_v); return; }
    if (v->type == J_STR) { escape_json_str(sb, v->str_v); return; }
    if (v->type == J_ARR) {
        if (v->arr.len == 0) { sb_append(sb, "[]"); return; }
        sb_append(sb, "[");
        for (size_t i = 0; i < v->arr.len; i++) {
            if (pretty) { sb_append(sb, "\n"); for (int k = 0; k < indent + 2; k++) sb_append_n(sb, " ", 1); }
            stringify_rec(sb, v->arr.items[i], pretty, indent + 2);
            if (i + 1 < v->arr.len) sb_append(sb, ",");
        }
        if (pretty) { sb_append(sb, "\n"); for (int k = 0; k < indent; k++) sb_append_n(sb, " ", 1); }
        sb_append(sb, "]");
        return;
    }
    if (v->obj.len == 0) { sb_append(sb, "{}"); return; }
    sb_append(sb, "{");
    for (size_t i = 0; i < v->obj.len; i++) {
        if (pretty) { sb_append(sb, "\n"); for (int k = 0; k < indent + 2; k++) sb_append_n(sb, " ", 1); }
        escape_json_str(sb, v->obj.entries[i].key);
        sb_append(sb, pretty ? ": " : ":");
        stringify_rec(sb, v->obj.entries[i].val, pretty, indent + 2);
        if (i + 1 < v->obj.len) sb_append(sb, ",");
    }
    if (pretty) { sb_append(sb, "\n"); for (int k = 0; k < indent; k++) sb_append_n(sb, " ", 1); }
    sb_append(sb, "}");
}

char *jstringify(const jval_t *v, int pretty, size_t *out_len) {
    strbuf_t sb;
    sb_init(&sb);
    stringify_rec(&sb, v, pretty, 0);
    if (out_len) *out_len = sb.len;
    return sb.data;
}
