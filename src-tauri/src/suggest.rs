use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::time::Duration;

use serde::Serialize;
use serde_json::json;

use crate::media::{self};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SuggestReply {
    pub content: String,
}

pub fn suggest_cut(
    base_url: &str,
    model: &str,
    api_key: &str,
    prompt: &str,
) -> Result<String, String> {
    let url = endpoint(base_url)?;
    validate_model(model)?;
    validate_secret(api_key)?;
    if prompt.trim().is_empty() || prompt.len() > 100_000 {
        return Err("粗剪目标无效".into());
    }
    let body = json!({
        "model": model,
        "temperature": 0,
        "messages": [
            {"role": "system", "content": "Return one JSON object and nothing else."},
            {"role": "user", "content": prompt}
        ]
    });
    let files = TempFiles::new()?;
    fs::write(&files.body, body.to_string()).map_err(|err| err.to_string())?;
    let mut headers = fs::File::create(&files.headers).map_err(|err| err.to_string())?;
    writeln!(headers, "Content-Type: application/json").map_err(|err| err.to_string())?;
    writeln!(headers, "Authorization: Bearer {api_key}").map_err(|err| err.to_string())?;
    headers.flush().map_err(|err| err.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&files.headers, fs::Permissions::from_mode(0o600))
            .map_err(|err| err.to_string())?;
        fs::set_permissions(&files.body, fs::Permissions::from_mode(0o600))
            .map_err(|err| err.to_string())?;
    }
    let captured = media::run_tool_timeout(
        &media::resolve_tool("curl")?,
        &[
            "--silent".into(),
            "--show-error".into(),
            "--max-time".into(),
            "60".into(),
            "-H".into(),
            format!("@{}", media::path_arg(&files.headers)?),
            "--data-binary".into(),
            format!("@{}", media::path_arg(&files.body)?),
            url,
        ],
        Duration::from_secs(70),
    )?;
    if !captured.status.success() {
        return Err(redact(&media::stderr_text(&captured.stderr), api_key));
    }
    let value: serde_json::Value = serde_json::from_slice(&captured.stdout)
        .map_err(|_| "模型接口没有返回 JSON".to_string())?;
    if let Some(message) = value["error"]["message"].as_str() {
        return Err(redact(message, api_key));
    }
    let content = value["choices"]
        .get(0)
        .and_then(|choice| choice["message"]["content"].as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if content.is_empty() || content.len() > 200_000 {
        return Err("模型没有返回剪辑决定".into());
    }
    Ok(redact(&content, api_key))
}

fn endpoint(base_url: &str) -> Result<String, String> {
    let base = base_url.trim().trim_end_matches('/');
    if base.len() < 12
        || base.len() > 300
        || base.contains(' ')
        || base.contains('\n')
        || base.contains('@')
    {
        return Err("模型接口无效".into());
    }
    let host = if let Some(rest) = base.strip_prefix("https://") {
        rest
    } else if let Some(rest) = base.strip_prefix("http://") {
        let host = rest
            .split('/')
            .next()
            .unwrap_or("")
            .split(':')
            .next()
            .unwrap_or("");
        if host != "127.0.0.1" && host != "localhost" {
            return Err("模型接口只接受 https，或本机的 http".into());
        }
        rest
    } else {
        return Err("模型接口无效".into());
    };
    if host.is_empty() {
        return Err("模型接口无效".into());
    }
    Ok(format!("{base}/chat/completions"))
}

fn validate_model(model: &str) -> Result<(), String> {
    let count = model.chars().count();
    if !(1..=80).contains(&count) {
        return Err("模型名称无效".into());
    }
    if !model
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-' | '/' | ':'))
    {
        return Err("模型名称无效".into());
    }
    Ok(())
}

fn validate_secret(api_key: &str) -> Result<(), String> {
    if api_key.len() < 8 || api_key.len() > 400 || api_key.chars().any(|ch| ch.is_whitespace()) {
        return Err("模型密钥无效".into());
    }
    Ok(())
}

fn redact(text: &str, secret: &str) -> String {
    let cleaned = if secret.len() >= 4 {
        text.replace(secret, "***")
    } else {
        text.to_string()
    };
    cleaned.chars().take(500).collect()
}

struct TempFiles {
    body: PathBuf,
    headers: PathBuf,
}

impl TempFiles {
    fn new() -> Result<Self, String> {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|err| err.to_string())?
            .as_nanos();
        let dir = std::env::temp_dir().join("smart-video-editor-model");
        fs::create_dir_all(&dir).map_err(|err| err.to_string())?;
        Ok(Self {
            body: dir.join(format!("{nanos}.json")),
            headers: dir.join(format!("{nanos}.headers")),
        })
    }
}

impl Drop for TempFiles {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.body);
        let _ = fs::remove_file(&self.headers);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn rejects_a_public_http_endpoint() {
        let err = suggest_cut(
            "http://example.com/v1",
            "gpt-test",
            "test-key-123",
            "保留开头",
        )
        .unwrap_err();
        assert!(err.contains("https"), "{err}");
        assert!(!err.contains("test-key-123"));
    }

    #[test]
    fn reads_a_decision_from_a_local_compatible_server() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request_bytes = Vec::new();
            let mut buf = [0u8; 2048];
            while request_bytes.len() < 100_000 {
                let read = stream.read(&mut buf).unwrap_or(0);
                if read == 0 {
                    break;
                }
                request_bytes.extend_from_slice(&buf[..read]);
                if String::from_utf8_lossy(&request_bytes).contains("保留开头") {
                    break;
                }
            }
            let request = String::from_utf8_lossy(&request_bytes);
            assert!(request.contains("Authorization: Bearer test-key-123"));
            assert!(request.contains("保留开头"));
            let body = r#"{"choices":[{"message":{"content":"{\"summary\":\"只留开头\",\"clips\":[{\"assetId\":\"asset-1\",\"inMs\":0,\"outMs\":2000}]}"}}]}"#;
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(response.as_bytes()).unwrap();
        });
        let content = suggest_cut(
            &format!("http://127.0.0.1:{port}/v1"),
            "local-model",
            "test-key-123",
            "保留开头",
        )
        .unwrap();
        assert!(content.contains("只留开头"), "{content}");
        assert!(!content.contains("test-key-123"));
    }
}
