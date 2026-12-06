import CommentEntity from '@/features/comment/comment.entity';
import { commentService } from '@/features/comment/comment.service';
import { registerUserChangedHandler } from '@/features/user/user.hooks';

/**
 * Answers `user`'s change broadcast: a cached thread page names each commenter, so a renamed,
 * deleted or restored account drops the threads it wrote in - see `CommentService.cleanThreadsOf`.
 */
export default function registerCommentBootstrap() {
	registerUserChangedHandler(CommentEntity.NAME, ({ ids }) =>
		commentService.cleanThreadsOf(ids),
	);
}
