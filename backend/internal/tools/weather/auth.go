package weather

import (
	"crypto/ed25519"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"os"
	"sync"
	"time"
)

// jwtSigner builds short-lived Ed25519 JWTs for the QWeather API. Tokens are
// cached in memory and refreshed shortly before expiry.
type jwtSigner struct {
	keyID       string
	developerID string
	projectID   string
	privateKey  ed25519.PrivateKey
	mu          sync.Mutex
	token       string
	expires     time.Time
}

func newJWTSigner(keyID, developerID, projectID, keyFile string) (*jwtSigner, error) {
	if keyID == "" || developerID == "" || projectID == "" || keyFile == "" {
		return nil, errors.New("JWT 配置不完整")
	}
	key, err := loadEd25519PrivateKey(keyFile)
	if err != nil {
		return nil, err
	}
	return &jwtSigner{keyID: keyID, developerID: developerID, projectID: projectID, privateKey: key}, nil
}

func loadEd25519PrivateKey(path string) (ed25519.PrivateKey, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("读取私钥失败: %w", err)
	}
	block, _ := pem.Decode(data)
	if block == nil {
		return nil, errors.New("私钥不是有效 PEM")
	}
	parsed, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, fmt.Errorf("解析 Ed25519 私钥失败: %w", err)
	}
	key, ok := parsed.(ed25519.PrivateKey)
	if !ok {
		return nil, errors.New("私钥不是 Ed25519")
	}
	return key, nil
}

func (s *jwtSigner) Token(now time.Time) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.token != "" && now.Before(s.expires.Add(-60*time.Second)) {
		return s.token, nil
	}
	iat := now.Unix() - 30
	exp := now.Unix() + 15*60
	header := map[string]any{"alg": "EdDSA", "kid": s.keyID}
	payload := map[string]any{"iss": s.developerID, "sub": s.projectID, "iat": iat, "exp": exp}
	rawHeader, err := json.Marshal(header)
	if err != nil {
		return "", err
	}
	rawPayload, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	enc := base64.RawURLEncoding
	unsigned := enc.EncodeToString(rawHeader) + "." + enc.EncodeToString(rawPayload)
	sig := ed25519.Sign(s.privateKey, []byte(unsigned))
	token := unsigned + "." + enc.EncodeToString(sig)
	s.token = token
	s.expires = time.Unix(exp, 0)
	return token, nil
}

func (s *jwtSigner) Invalidate() {
	s.mu.Lock()
	s.token = ""
	s.expires = time.Time{}
	s.mu.Unlock()
}
