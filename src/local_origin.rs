//! Keep navigation and the local identity provider on the same cookie origin.
//! Only development loopback aliases on the published port are interchangeable.
use axum::{
    extract::{Request, State},
    http::{HeaderMap, Method, Uri, header, uri::Authority},
    middleware::Next,
    response::{IntoResponse, Redirect, Response},
};
use url::Url;

pub async fn canonical(State(public): State<Url>, request: Request, next: Next) -> Response {
    match destination(&public, request.method(), request.headers(), request.uri()) {
        Some(url) => Redirect::temporary(&url).into_response(),
        None => next.run(request).await,
    }
}

fn destination(public: &Url, method: &Method, headers: &HeaderMap, uri: &Uri) -> Option<String> {
    let path = uri.path();
    if method != Method::GET
        || !(matches!(path, "/" | "/archives")
            || path.starts_with("/archives/")
            || path.starts_with("/auth/login/"))
    {
        return None;
    }
    let incoming = headers
        .get(header::HOST)?
        .to_str()
        .ok()?
        .parse::<Authority>()
        .ok()?;
    if !matches!(incoming.host(), "localhost" | "127.0.0.1" | "[::1]")
        || incoming.host() == public.host_str()?
        || incoming.port_u16() != public.port()
    {
        return None;
    }
    Some(format!(
        "{}{}",
        public.origin().ascii_serialization(),
        uri.path_and_query()?
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn target(method: Method, host: &str, path: &str) -> Option<String> {
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, host.parse().unwrap());
        destination(
            &Url::parse("http://127.0.0.1:8080/").unwrap(),
            &method,
            &headers,
            &path.parse().unwrap(),
        )
    }

    #[test]
    fn local_alias_navigations_are_canonical_before_sign_in() {
        for path in [
            "/",
            "/archives/demo/investigate/timeline?from=start&until=end",
            "/auth/login/local?return_to=%2Farchives",
        ] {
            assert_eq!(
                target(Method::GET, "localhost:8080", path),
                Some(format!("http://127.0.0.1:8080{path}"))
            );
            assert_eq!(target(Method::GET, "127.0.0.1:8080", path), None);
        }
    }

    #[test]
    fn no_cross_port_redirect_or_replay_of_api_requests_or_callbacks() {
        assert_eq!(target(Method::GET, "localhost:8081", "/"), None);
        assert_eq!(target(Method::GET, "example.org:8080", "/"), None);
        for path in ["/auth/callback/local", "/api/session", "/healthz"] {
            assert_eq!(target(Method::GET, "localhost:8080", path), None);
        }
        assert_eq!(target(Method::POST, "localhost:8080", "/"), None);
    }
}
