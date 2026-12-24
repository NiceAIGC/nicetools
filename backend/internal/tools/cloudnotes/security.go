package cloudnotes

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"math/big"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/argon2"
	"golang.org/x/crypto/bcrypt"

	"nicetools/backend/internal/model"
)

const (
	argonTime    = 2
	argonMemory  = 19 * 1024
	argonThreads = 1
	argonKeyLen  = 32
	argonSaltLen = 16
)

// 限制并发 KDF，避免大量解锁/分享请求同时占满内存。
var kdfSlots = make(chan struct{}, 4)

func acquireKDF(ctx context.Context) error {
	select {
	case kdfSlots <- struct{}{}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func releaseKDF() { <-kdfSlots }

// hashPassword 生成 Argon2id PHC 字符串；参数随哈希保存，便于以后升级。
func hashPassword(ctx context.Context, password string) (string, error) {
	if err := acquireKDF(ctx); err != nil {
		return "", err
	}
	defer releaseKDF()
	var salt [argonSaltLen]byte
	if _, err := rand.Read(salt[:]); err != nil {
		return "", err
	}
	sum := argon2.IDKey([]byte(password), salt[:], argonTime, argonMemory, argonThreads, argonKeyLen)
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s",
		argon2.Version, argonMemory, argonTime, argonThreads,
		base64.RawStdEncoding.EncodeToString(salt[:]),
		base64.RawStdEncoding.EncodeToString(sum)), nil
}

var errInvalidHash = errors.New("密码哈希格式无效")

func parsePasswordHash(encoded string) (argon2Params, []byte, []byte, error) {
	var p argon2Params
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 || parts[0] != "" || parts[1] != "argon2id" {
		return p, nil, nil, errInvalidHash
	}
	version, err := strconv.Atoi(strings.TrimPrefix(parts[2], "v="))
	if err != nil || version != argon2.Version {
		return p, nil, nil, errInvalidHash
	}
	for _, kv := range strings.Split(parts[3], ",") {
		k, v, ok := strings.Cut(kv, "=")
		if !ok {
			return p, nil, nil, errInvalidHash
		}
		n, err := strconv.Atoi(v)
		if err != nil {
			return p, nil, nil, errInvalidHash
		}
		switch k {
		case "m":
			p.memory = uint32(n)
		case "t":
			p.time = uint32(n)
		case "p":
			p.threads = uint8(n)
		}
	}
	if p.memory < 8*1024 || p.memory > 256*1024 || p.time < 1 || p.time > 8 || p.threads < 1 || p.threads > 4 {
		return p, nil, nil, errInvalidHash
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil || len(salt) < 8 || len(salt) > 64 {
		return p, nil, nil, errInvalidHash
	}
	sum, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil || len(sum) < 16 || len(sum) > 64 {
		return p, nil, nil, errInvalidHash
	}
	return p, salt, sum, nil
}

type argon2Params struct {
	memory  uint32
	time    uint32
	threads uint8
}

// checkPassword 校验便签/分享密码；格式损坏的哈希按不匹配处理。
func checkPassword(ctx context.Context, encoded, password string) (bool, error) {
	p, salt, expected, err := parsePasswordHash(encoded)
	if err != nil {
		return false, nil
	}
	if err := acquireKDF(ctx); err != nil {
		return false, err
	}
	defer releaseKDF()
	actual := argon2.IDKey([]byte(password), salt, p.time, p.memory, p.threads, uint32(len(expected)))
	return subtle.ConstantTimeCompare(actual, expected) == 1, nil
}

func checkAccountPassword(user *model.User, password string) bool {
	if user == nil || user.PasswordHash == "" {
		return false
	}
	return bcrypt.CompareHashAndPassword([]byte(user.PasswordHash), []byte(password)) == nil
}

// ---- 无状态解锁令牌 ----

func issueUnlock(v *vault, n *note, now time.Time, ttl time.Duration) unlockView {
	exp := now.Add(ttl).UTC()
	payload := fmt.Sprintf("v1:%d:%d:%d:%d", n.ID, n.UserID, n.LockRev, exp.Unix())
	token := base64.RawURLEncoding.EncodeToString([]byte(payload)) + "." +
		base64.RawURLEncoding.EncodeToString(v.Sign([]byte(payload)))
	return unlockView{Token: token, ExpiresAt: exp}
}

// verifyUnlock 校验签名、有效期、归属、记录与 lock_rev；修改密码/锁定/重置后旧令牌自然失效。
func verifyUnlock(v *vault, n *note, token string, now time.Time) bool {
	if v == nil || n == nil || token == "" || len(token) > 512 {
		return false
	}
	payloadPart, sigPart, ok := strings.Cut(token, ".")
	if !ok {
		return false
	}
	payload, err := base64.RawURLEncoding.DecodeString(payloadPart)
	if err != nil {
		return false
	}
	sig, err := base64.RawURLEncoding.DecodeString(sigPart)
	if err != nil || !v.Verify(payload, sig) {
		return false
	}
	parts := strings.Split(string(payload), ":")
	if len(parts) != 5 || parts[0] != "v1" {
		return false
	}
	id, err1 := strconv.ParseUint(parts[1], 10, 64)
	userID, err2 := strconv.ParseUint(parts[2], 10, 32)
	rev, err3 := strconv.ParseUint(parts[3], 10, 32)
	exp, err4 := strconv.ParseInt(parts[4], 10, 64)
	if err1 != nil || err2 != nil || err3 != nil || err4 != nil {
		return false
	}
	return exp > now.Unix() && id == n.ID && uint(userID) == n.UserID && uint32(rev) == n.LockRev
}

// ---- 随机标识与分享令牌 ----

func newNoteID() (uint64, error) {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		return 0, err
	}
	// 53-bit 随机数：无法按序号枚举，且落在 JavaScript 安全整数范围内。
	return (binary.LittleEndian.Uint64(b[:]) >> 12) + 1, nil
}

func randomToken(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

const sharePasswordAlphabet = "0123456789abcdefghijklmnopqrstuvwxyz"

// generateSharePassword 生成提取密码：数字 + 小写字母，默认 6 位；管理员提高最小长度时自动满足。
func generateSharePassword(min int) (string, error) {
	length := 6
	if min > length {
		length = min
	}
	if length > maxPasswordRunes {
		length = maxPasswordRunes
	}
	limit := big.NewInt(int64(len(sharePasswordAlphabet)))
	out := make([]byte, length)
	for i := range out {
		n, err := rand.Int(rand.Reader, limit)
		if err != nil {
			return "", err
		}
		out[i] = sharePasswordAlphabet[n.Int64()]
	}
	return string(out), nil
}

func sha256Hex(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])
}

// ---- 失败限流（进程内、按 key 滑动窗口） ----

const (
	maxAttempts     = 5
	attemptWindow   = 10 * time.Minute
	maxLimiterItems = 4096
)

type attemptEntry struct {
	failures int
	reset    time.Time
}

type attemptLimiter struct {
	mu      sync.Mutex
	entries map[string]attemptEntry
}

func newAttemptLimiter() *attemptLimiter {
	return &attemptLimiter{entries: map[string]attemptEntry{}}
}

// blocked 返回是否限流及剩余秒数。
func (l *attemptLimiter) blocked(key string, now time.Time) (bool, int) {
	l.mu.Lock()
	defer l.mu.Unlock()
	entry, ok := l.entries[key]
	if !ok || !now.Before(entry.reset) {
		if ok {
			delete(l.entries, key)
		}
		return false, 0
	}
	if entry.failures < maxAttempts {
		return false, 0
	}
	wait := int(math.Ceil(entry.reset.Sub(now).Seconds()))
	if wait < 1 {
		wait = 1
	}
	return true, wait
}

func (l *attemptLimiter) fail(key string, now time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	entry, ok := l.entries[key]
	if !ok || !now.Before(entry.reset) {
		entry = attemptEntry{reset: now.Add(attemptWindow)}
	}
	entry.failures++
	l.entries[key] = entry
	if len(l.entries) > maxLimiterItems {
		for k, v := range l.entries {
			if !now.Before(v.reset) {
				delete(l.entries, k)
			}
		}
		for k := range l.entries {
			if len(l.entries) <= maxLimiterItems {
				break
			}
			delete(l.entries, k)
		}
	}
}

func (l *attemptLimiter) success(key string) {
	l.mu.Lock()
	delete(l.entries, key)
	l.mu.Unlock()
}
