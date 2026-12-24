# 0410. `repo#123`은 같은 owner의 형제 리포로, `owner/repo#123`은 명시한 owner로 해석한다

- Status: Accepted
- Date: 2026-12-24
- Source: 사용자의 크로스 리포 참조 링크 요청, [데이터 흐름 §8.6](../architecture/data-flow.md), [ADR-0050](0050-remote-github-reference-links.md)
- 관계: ADR-0050의 탐지 문법(`(?<!\w)#(\d+)\b`)과 `abc#12` 제외 규칙, 두 surface가 탐지 코드를 따로 갖는 구성을 정정한다. 저장소 정본, 인증, 응답 적용 규칙은 유지한다.

## Context

터미널 링크는 현재 리포를 가리키는 `#123`만 인식했다. 여러 리포를 함께 작업하면 에이전트가 `v3_fe#1234`나 GitHub 표준 표기인 `ABC/v3_fe#1234`로 다른 리포의 PR을 적는데, ADR-0050은 `#` 앞에 단어 문자가 붙은 표기를 오탐으로 보고 모두 제외했다.

리포 이름과 일반 단어는 글자만으로 구분할 수 없다. 리포 존재를 조회하면 확실하지만 hover마다 네트워크와 인증이 필요해진다.

범위는 GitHub 리포에 있는 pane의 평문 참조다. 다른 forge, 여러 행에 걸친 참조, 리포 존재 확인은 비목표다.

## Decision

**`#번호` 앞 단어 전체가 GitHub 이름 규칙을 통과하면 리포로 해석하고, owner가 없으면 pane 리포의 owner를 쓴다.**

- `#123`은 현재 리포, `repo#123`은 같은 owner의 리포, `owner/repo#123`은 명시한 owner의 리포다. 모두 `/issues/{n}`으로 연다.
- 리포 이름은 `[A-Za-z0-9._-]` 1~100자이며 `.`, `..`, `.git`·`.wiki`로 끝나는 이름은 제외한다. owner는 영숫자와 단일 하이픈으로 된 39자 이하 이름이고, 관리형 계정의 `_shortcode`를 허용한다.
- 단어의 일부만 규칙에 맞으면 링크를 만들지 않는다. 다른 문자에 붙은 단어(`한글repo#1`, `user@repo#1`)와 `/`가 둘 이상인 경로·URL이 해당한다.
- 이름 규칙은 통과하지만 뜻이 다른 두 경우를 따로 처리한다. `v1.2#3` 같은 버전 표기는 제외하고, `PR#12`·`issue#12` 같은 라벨은 현재 리포의 번호로 읽는다.
- pane이 GitHub 리포가 아니면 owner를 명시한 표기도 링크로 만들지 않는다. GitLab 같은 다른 forge의 `group/project#12`를 GitHub로 보내지 않기 위해서다.
- 문법과 URL 생성은 `ui/src/lib/github-ref.ts`가 소유하고 desktop과 Remote가 함께 쓴다. 구형 iOS WebKit을 위해 lookbehind를 쓰지 않는다.

## Alternatives Considered

- **GitHub API로 리포 존재 확인:** 오탐은 없어지지만 hover 경로에 네트워크, 인증, 캐시가 들어온다. 잘못된 링크의 비용은 404 페이지 하나라 기각했다.
- **로컬 형제 디렉터리만 허용:** clone하지 않은 리포와 디렉터리 이름이 다른 clone을 놓치고, Remote에는 새 조회 API가 필요해 기각했다.
- **`owner/repo#123` 제외:** 형제 리포 해석과 섞이지 않게 `/`를 어차피 판별해야 하고, GitHub 표준 표기라 함께 지원한다.

## Consequences

- 크로스 리포 참조를 desktop과 Remote에서 바로 연다. API와 설정은 바뀌지 않는다.
- `abc#12`나 `src/foo#12`처럼 이름 규칙에 맞는 일반 텍스트도 링크가 되며, 없는 리포면 GitHub 404가 열린다.
- 이름이 `pr`·`issue`이거나 버전 모양인 리포는 짧은 표기로 열 수 없다.
- 오탐이 실제로 거슬리거나 다른 forge를 지원하게 되면 재검토한다.
