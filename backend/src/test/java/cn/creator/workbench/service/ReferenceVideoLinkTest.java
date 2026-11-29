package cn.creator.workbench.service;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

class ReferenceVideoLinkTest {
    private final ReferenceVideoLink links = new ReferenceVideoLink("scripts/download-reference-video.py");

    @Test
    void readsUrlFromPlatformShareText() {
        var link = links.parse("复制此内容观看视频 https://v.douyin.com/example/，打开抖音。");
        assertEquals("https://v.douyin.com/example/", link.toString());
    }

    @Test
    void rejectsLocalAddressesCredentialsAndUnexpectedSchemes() {
        for (String value : new String[] {
                "http://127.0.0.1/video.mp4", "http://localhost/video.mp4",
                "http://[::ffff:127.0.0.1]/video.mp4", "file:///video.mp4",
                "https://user:password@example.com/video.mp4", "https://example.com:8088/video.mp4"
        }) {
            var error = assertThrows(BusinessException.class, () -> links.parse(value), value);
            assertEquals(400, error.getStatus());
        }
    }
}
